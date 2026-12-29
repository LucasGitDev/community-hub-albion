import "reflect-metadata";
import { Test } from "@nestjs/testing";
import {
  banUser,
  createDb,
  createEvent,
  grantRole,
  listEventRoles,
  runMigrations,
  saveEventTemplate,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "@albion-hub/db";
import type { EventDto, Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { getBanStatus } from "@albion-hub/db";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EVENT_CALL_TIMING, EventCallLockService, type EventCallTiming } from "./event-call-lock.service.js";
import { MemberBanService } from "../members/member-ban.service.js";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { BanRoleRemovalService } from "../members/ban-role-removal.service.js";
import { MEMBER_ACCESS_HOOK } from "../members/member-access.hook.js";
import { EVENT_VOICE_GATEWAY, type EventVoiceGateway, type MemberConnectOverwrite } from "./event-voice.gateway.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da permissão da call não podem ser pulados");

const WAITING = "623456789012345678";
const CALL = "888000000000000001";
const TIMING: EventCallTiming = { callTimeoutMs: 300, lockTimeoutMs: 5000 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Discord falso da permissão de entrada (TASK-111), com um estado por canal. Guarda o que o bot escreve de verdade:
 * a sobrescrita do `@everyone` (call fechada) e, por pessoa, `Connect` permitido, negado ou nenhum, com "outras
 * permissões" marcadas. Cada escrita entra em `writes`, para o teste provar o que foi e o que não foi chamado.
 * `fail` e `hang` simulam o Discord recusando ou não respondendo a uma pessoa; `slowMs` e `lockSlowMs` deixam a
 * escrita em voo, para os testes de corrida.
 */
type Member = { connect: "allow" | "deny" | null; other: boolean };
function fakeConnectDiscord() {
  const channels = new Map<string, { locked: boolean; gone: boolean; members: Map<string, Member> }>();
  const channel = (id: string) => {
    let c = channels.get(id);
    if (!c) channels.set(id, (c = { locked: false, gone: false, members: new Map() }));
    return c;
  };
  const writes: string[] = [];
  let reads = 0;
  const fail = { read: false, grant: new Set<string>(), revoke: new Set<string>(), hang: new Set<string>(), lock: false };
  const timing = { slowMs: 0, lockSlowMs: 0 };

  const refuse = (): never => {
    throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
  };

  const gateway: EventVoiceGateway = {
    waitingChannelId: () => WAITING,
    async createChannel() {
      return CALL;
    },
    async deleteChannel() {},
    async listMembersInChannel() {
      return [];
    },
    async moveMember() {},
    async postToChannel() {
      return "msg";
    },
    async sendDirectMessage() {},
    async mentionInChannel() {},
    async readCallConnect(channelId) {
      reads++;
      if (fail.read) refuse();
      const c = channel(channelId);
      if (c.gone) return null;
      const snapshot = new Map<string, MemberConnectOverwrite>();
      for (const [id, m] of c.members) snapshot.set(id, { connectAllowed: m.connect === "allow", connectDenied: m.connect === "deny", hasOtherBits: m.other });
      return { everyoneLocked: c.locked, members: snapshot };
    },
    async grantConnect(channelId, discordId) {
      writes.push(`grant:${discordId}`);
      if (fail.hang.has(discordId)) await new Promise<never>(() => undefined);
      await sleep(timing.slowMs);
      if (fail.grant.has(discordId)) refuse();
      const c = channel(channelId);
      c.members.set(discordId, { connect: "allow", other: c.members.get(discordId)?.other ?? false });
    },
    async revokeConnect(channelId, discordId, _reason, keepOtherBits) {
      writes.push(`revoke:${discordId}`);
      if (fail.hang.has(discordId)) await new Promise<never>(() => undefined);
      await sleep(timing.slowMs);
      if (fail.revoke.has(discordId)) refuse();
      const c = channel(channelId);
      if (keepOtherBits) c.members.set(discordId, { connect: null, other: true });
      else c.members.delete(discordId);
    },
    async setChannelConnectLock(channelId, locked, allowDiscordIds, clearDiscordIds) {
      writes.push(`lock:${locked}`);
      await sleep(timing.lockSlowMs);
      if (fail.lock) refuse();
      const c = channel(channelId);
      c.locked = locked;
      for (const id of allowDiscordIds) c.members.set(id, { connect: "allow", other: c.members.get(id)?.other ?? false });
      // Mesma regra do gateway real: só a liberação do bot sai; outras permissões ficam.
      for (const id of clearDiscordIds) {
        const m = c.members.get(id);
        if (m?.connect !== "allow") continue;
        if (m.other) c.members.set(id, { connect: null, other: true });
        else c.members.delete(id);
      }
      return { failed: 0 };
    },
  };

  return {
    gateway,
    writes,
    timing,
    fail,
    reads: () => reads,
    clearWrites: () => {
      writes.length = 0;
      reads = 0;
    },
    /** Quem consegue entrar agora: com a call fechada, só quem tem `Connect` permitido. */
    canConnect: (discordId: string, channelId = CALL) => {
      const c = channel(channelId);
      return !c.locked || c.members.get(discordId)?.connect === "allow";
    },
    locked: (channelId = CALL) => channel(channelId).locked,
    member: (discordId: string, channelId = CALL) => channel(channelId).members.get(discordId),
    /** Estado de uma pessoa no Discord, para o teste montar permissões postas à mão. */
    setMember: (discordId: string, m: Member, channelId = CALL) => channel(channelId).members.set(discordId, m),
    /** Some com o canal na mão, como se alguém tivesse apagado no Discord. */
    removeChannel: (channelId = CALL) => {
      channel(channelId).gone = true;
    },
    reset: () => {
      channels.clear();
      writes.length = 0;
      reads = 0;
      fail.read = false;
      fail.grant.clear();
      fail.revoke.clear();
      fail.hang.clear();
      fail.lock = false;
      timing.slowMs = 0;
      timing.lockSlowMs = 0;
    },
  };
}

/** Vaga de uma role deste evento (o id da vaga é do evento, não do cargo global). Tank tem 2 vagas; Healer, 5. */
const slot = (event: EventDto, role: "Tank" | "Healer") => event.roles.find((r) => r.name === role)!.id;

const timeline = new FakeTimelinePublisher();
const discord = fakeConnectDiscord();

/** Espera a fila de canais esvaziar: quando zera, toda reaplicação já escreveu (ou decidiu não escrever). */
async function drain(locks: EventCallLockService) {
  const until = Date.now() + 5000;
  while (locks.pendingWork > 0) {
    if (Date.now() > until) throw new Error("fila de canais não esvaziou");
    await sleep(5);
  }
}

describe.skipIf(!baseUrl)("permissão de entrada da call acompanha a lista (TASK-111, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let templateId: string;
  let owner: string;
  let ownerDiscordId: string;
  let staff: string;
  let seq = 0;
  const apps: { close: () => Promise<void> }[] = [];

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_call_lock`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    ownerDiscordId = "790000000000000001";
    owner = await member(ownerDiscordId, ["member", "caller"]);
    staff = await member("790000000000000002", ["member", "staff"]);

    const roles = await listEventRoles(handle.db);
    const tankId = roles.find((r) => r.name === "Tank")!.id;
    const healerId = roles.find((r) => r.name === "Healer")!.id;
    const saved = await saveEventTemplate(handle.db, {
      name: "Template da permissão da call",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: tankId, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: healerId, slots: 5, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    for (const app of apps.splice(0)) await app.close();
    await handle?.close();
  });

  beforeEach(() => {
    discord.reset();
    timeline.clear();
  });

  /** Sobe o serviço como um processo: instância nova, mesmo banco e mesmo Discord. */
  async function boot() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventsService,
        EventSignupsService,
        EventCallLockService,
        // Banir e desbanir pelo serviço real do membro: o gancho é o mesmo que o BotModule fornece.
        MemberBanService,
        BanRoleRemovalService,
        BlacklistService,
        { provide: MEMBER_ACCESS_HOOK, useExisting: EventCallLockService },
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: EVENT_VOICE_GATEWAY, useValue: discord.gateway },
        { provide: EVENT_CALL_TIMING, useValue: TIMING },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    apps.push(app);
    return {
      app,
      events: moduleRef.get(EventsService),
      signups: moduleRef.get(EventSignupsService),
      locks: moduleRef.get(EventCallLockService),
      members: moduleRef.get(MemberBanService),
    };
  }

  async function member(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-4)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    return user.id;
  }

  const newMember = async () => {
    const discordId = `79000000000000${String(++seq + 20).padStart(4, "0")}`;
    return { id: await member(discordId, ["member"]), discordId };
  };

  async function eventWith(name: string) {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    return created.event;
  }

  /**
   * Evento em andamento com a call criada, duas pessoas confirmadas em Tank (2 vagas) e uma na espera.
   * Com `locked`, a call já está fechada pelo mesmo caminho que o menu usa.
   */
  async function runningEvent(name: string, opts: { locked: boolean; channel?: boolean; channelId?: string } = { locked: true }) {
    const { signups, events, locks } = current!;
    const created = await eventWith(name);
    expect((await events.transition(created.id, "open", owner)).ok).toBe(true);
    const confirmedA = await newMember();
    const confirmedB = await newMember();
    const waiting = await newMember();
    const tankSlot = slot((await events.get(created.id))!, "Tank");
    for (const p of [confirmedA, confirmedB, waiting]) expect((await signups.join(created.id, p.id, tankSlot)).ok).toBe(true);
    expect((await events.transition(created.id, "start", owner)).ok).toBe(true);
    const channelId = opts.channelId ?? CALL;
    if (opts.channel !== false) await setEventVoiceChannelId(handle.db, created.id, channelId);
    if (opts.locked) await locks.lockCall(created.id, channelId, true, `Menu da call do evento ${name}`);
    await drain(locks);
    discord.clearWrites();
    timeline.clear();
    return { event: (await events.get(created.id))!, channelId, confirmedA, confirmedB, waiting };
  }

  let current: Awaited<ReturnType<typeof boot>> | null = null;
  beforeEach(async () => {
    current = await boot();
  });
  // Cada teste sobe a própria instância; as antigas já saíram da fila (onModuleDestroy desassina os ganchos).
  afterAll(() => {
    current = null;
  });

  const failures = () => timeline.ofAction("event.call_access_failed");
  const reload = (event: EventDto) => current!.events.get(event.id).then((e) => e!);
  /** Quem está ativo na lista: cancelada fica no histórico e não conta. */
  const listed = async (eventId: string) => (await current!.signups.list(eventId)).filter((s) => s.status !== "cancelled").map((s) => s.userId);

  describe("cada caminho que muda a lista (com a call fechada)", () => {
    it.each([
      {
        caminho: "entrar no meio pela pergunta ou pelo painel (addLate) ganha Connect",
        act: async (ev: EventDto) => {
          const p = await newMember();
          await current!.signups.addLate({ eventId: ev.id, userId: p.id, slotId: slot(ev, "Healer"), actorUserId: staff });
          return p;
        },
        expectWrites: (p: { discordId: string }) => [`grant:${p.discordId}`],
        expectAllowed: (p: { discordId: string }) => discord.canConnect(p.discordId),
        allowed: true,
      },
      {
        caminho: "tirado do evento (remove) perde a liberação, sem expulsar quem já está dentro (PE10)",
        act: async (_ev: EventDto, base: { confirmedA: { id: string; discordId: string } }) => {
          await current!.signups.remove(_ev.id, base.confirmedA.id, staff);
          return base.confirmedA;
        },
        expectWrites: (p: { discordId: string }) => [`revoke:${p.discordId}`],
        expectAllowed: (p: { discordId: string }) => discord.canConnect(p.discordId),
        allowed: false,
      },
      {
        caminho: "caller troca confirmado de role: segue na lista, segue liberado",
        act: async (ev: EventDto, base: { confirmedB: { id: string; discordId: string } }) => {
          const moved = await current!.signups.move(ev.id, base.confirmedB.id, { kind: "role", slotId: slot(ev, "Healer") }, staff);
          expect(moved.ok).toBe(true);
          return base.confirmedB;
        },
        expectWrites: () => [],
        expectAllowed: (p: { discordId: string }) => discord.canConnect(p.discordId),
        allowed: true,
      },
      {
        caminho: "vagas da role sobem e promovem a espera: quem já estava na lista segue liberado",
        act: async (ev: EventDto, base: { waiting: { id: string; discordId: string } }) => {
          const changed = await current!.events.setRoleSlots(ev.id, slot(ev, "Tank"), 3, staff);
          expect(changed.ok).toBe(true);
          return base.waiting;
        },
        expectWrites: () => [],
        expectAllowed: (p: { discordId: string }) => discord.canConnect(p.discordId),
        allowed: true,
      },
    ])("$caminho", async ({ act, expectWrites, expectAllowed, allowed }) => {
      const base = await runningEvent(`Caminho ${++seq}`);
      const who = await act(base.event, base);
      await drain(current!.locks);
      expect(discord.writes).toEqual(expectWrites(who));
      expect(expectAllowed(who)).toBe(allowed);
    });
  });

  it("call aberta: entrar no meio não escreve nada no Discord (item 3)", async () => {
    const base = await runningEvent("Call aberta nao escreve", { locked: false });
    const p = await newMember();
    await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
    await drain(current!.locks);
    expect(discord.writes).toEqual([]);
    expect(discord.locked()).toBe(false);
  });

  it("sem canal de voz, evento fora de andamento ou canal apagado: silêncio, nada escrito e nada publicado (item 7)", async () => {
    const semCanal = await runningEvent("Sem canal", { locked: false, channel: false });
    const p = await newMember();
    await current!.signups.addLate({ eventId: semCanal.event.id, userId: p.id, slotId: slot(semCanal.event, "Healer"), actorUserId: staff });
    await drain(current!.locks);
    expect(discord.reads()).toBe(0);
    expect(discord.writes).toEqual([]);

    const apagado = await runningEvent("Canal apagado na mao");
    discord.removeChannel();
    await current!.signups.remove(apagado.event.id, apagado.confirmedA.id, staff);
    await drain(current!.locks);
    expect(discord.writes).toEqual([]);
    expect(failures()).toEqual([]);

    const finished = await runningEvent("Evento ja finalizado");
    discord.reset();
    expect((await current!.events.transition(finished.event.id, "finish", owner)).ok).toBe(true);
    const late = await newMember();
    const attempt = await current!.signups.addLate({ eventId: finished.event.id, userId: late.id, slotId: slot(finished.event, "Healer"), actorUserId: staff });
    expect(attempt.ok).toBe(false);
    await drain(current!.locks);
    expect(discord.writes).toEqual([]);
  });

  it("(defeito 3) fechar de novo tira a liberação de quem foi banido depois de entrar", async () => {
    const base = await runningEvent("Banido depois de entrar");
    expect(discord.canConnect(base.confirmedA.discordId)).toBe(true);
    expect(await banUser(handle.db, { userId: base.confirmedA.id, actorId: staff, reason: "teste" })).toMatchObject({ ok: true });
    await current!.locks.lockCall(base.event.id, CALL, true, "fechar de novo");
    await drain(current!.locks);
    expect(discord.member(base.confirmedA.discordId)).toBeUndefined();
    expect(discord.canConnect(base.confirmedA.discordId)).toBe(false);
    expect(discord.canConnect(base.confirmedB.discordId)).toBe(true);
  });

  it("(defeito 3) abrir limpa a liberação de banido e de todo inscrito ativo, preservando o que foi posto à mão", async () => {
    const base = await runningEvent("Abrir limpa tudo");
    expect(await banUser(handle.db, { userId: base.confirmedA.id, actorId: staff, reason: "teste" })).toMatchObject({ ok: true });
    // Mexidas à mão no Discord: B com outra permissão, e a espera com negação de Connect.
    discord.setMember(base.confirmedB.discordId, { connect: "allow", other: true });
    discord.setMember(base.waiting.discordId, { connect: "deny", other: false });

    await current!.locks.lockCall(base.event.id, CALL, false, "abrir");
    await drain(current!.locks);

    expect(discord.locked()).toBe(false);
    // Banido com liberação do bot: sai.
    expect(discord.member(base.confirmedA.discordId)).toBeUndefined();
    // Inscrito ativo com liberação do bot e outra permissão: sai só o Connect.
    expect(discord.member(base.confirmedB.discordId)).toEqual({ connect: null, other: true });
    // Negação posta à mão não é tocada.
    expect(discord.member(base.waiting.discordId)).toEqual({ connect: "deny", other: false });
  });

  it("banido inscrito nunca ganha liberação: fechar a call e mexer na lista não o liberam (item 8)", async () => {
    const base = await runningEvent("Banido na lista", { locked: false });
    expect(await banUser(handle.db, { userId: base.confirmedA.id, actorId: staff, reason: "teste" })).toMatchObject({ ok: true });
    await current!.locks.lockCall(base.event.id, CALL, true, "fechar");
    await drain(current!.locks);
    expect(discord.canConnect(base.confirmedA.discordId)).toBe(false);
    expect(discord.canConnect(base.confirmedB.discordId)).toBe(true);
    expect(discord.writes).toEqual(["lock:true"]);

    discord.clearWrites();
    await current!.signups.move(base.event.id, base.confirmedA.id, { kind: "waitlist" }, staff);
    await drain(current!.locks);
    expect(discord.writes).toEqual([]);
    expect(discord.canConnect(base.confirmedA.discordId)).toBe(false);
  });

  describe("corrida (item 5)", () => {
    it("duas mudanças seguidas da mesma pessoa: o resultado final bate com a lista", async () => {
      const base = await runningEvent("Corrida mesma pessoa");
      discord.timing.slowMs = 30;
      const p = await newMember();
      await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await current!.signups.remove(base.event.id, p.id, staff);
      await drain(current!.locks);
      expect(await listed(base.event.id)).not.toContain(p.id);
      expect(discord.canConnect(p.discordId)).toBe(false);
    });

    it("mudança no meio de fechar: quem entra enquanto a call fecha fica liberado", async () => {
      const base = await runningEvent("Corrida fechar", { locked: false });
      discord.timing.lockSlowMs = 60;
      const lock = current!.locks.lockCall(base.event.id, CALL, true, "fechar");
      const p = await newMember();
      await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await lock;
      await drain(current!.locks);
      expect(discord.locked()).toBe(true);
      expect(discord.canConnect(p.discordId)).toBe(true);
      expect(discord.canConnect(base.confirmedA.discordId)).toBe(true);
    });

    it("mudança no meio de abrir: com a call aberta, quem entra não ganha escrita e a call fica aberta", async () => {
      const base = await runningEvent("Corrida abrir");
      discord.timing.lockSlowMs = 60;
      const open = current!.locks.lockCall(base.event.id, CALL, false, "abrir");
      const p = await newMember();
      await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await open;
      await drain(current!.locks);
      expect(discord.locked()).toBe(false);
      expect(discord.writes).toEqual(["lock:false"]);
    });
  });

  describe("falha do Discord (item 4): a lista segue e a timeline registra uma linha", () => {
    it("recusa do Discord: a inscrição fica, a linha sai uma vez com a frase do erro, e não há nova tentativa", async () => {
      const base = await runningEvent("Falha recusa");
      const p = await newMember();
      discord.fail.grant.add(p.discordId);
      const added = await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      expect(added.ok).toBe(true);
      await drain(current!.locks);
      expect(await listed(base.event.id)).toContain(p.id);
      expect(discord.writes).toEqual([`grant:${p.discordId}`]);
      expect(failures()).toHaveLength(1);
      expect(failures()[0]).toMatchObject({
        action: "event.call_access_failed",
        target: { discordId: p.discordId },
        recordId: base.event.id,
        details: expect.arrayContaining([expect.objectContaining({ name: "Motivo", value: expect.stringContaining("Bot sem permissão no Discord") })]),
      });
    });

    it("Discord que não responde: estoura o prazo, publica uma linha e a fila segue para a próxima mudança", async () => {
      const base = await runningEvent("Falha prazo");
      const stuck = await newMember();
      const next = await newMember();
      discord.fail.hang.add(stuck.discordId);
      await current!.signups.addLate({ eventId: base.event.id, userId: stuck.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await current!.signups.addLate({ eventId: base.event.id, userId: next.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await drain(current!.locks);
      expect(failures()).toHaveLength(1);
      expect(failures()[0]!.details).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Motivo", value: expect.stringContaining("não respondeu") })]));
      expect(discord.canConnect(next.discordId)).toBe(true);
      expect(current!.locks.pendingChannels).toBe(0);
    });

    it("leitura do Discord falha: uma linha sem pessoa, e a inscrição segue", async () => {
      const base = await runningEvent("Falha leitura");
      discord.fail.read = true;
      await current!.signups.remove(base.event.id, base.confirmedA.id, staff);
      await drain(current!.locks);
      expect(failures()).toHaveLength(1);
      expect(failures()[0]!.target).toMatchObject({ name: base.event.name });
      expect(await listed(base.event.id)).not.toContain(base.confirmedA.id);
    });

    it("sucesso não publica: a mudança da lista já tem a própria linha", async () => {
      const base = await runningEvent("Sucesso sem linha");
      const p = await newMember();
      await current!.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
      await drain(current!.locks);
      expect(discord.canConnect(p.discordId)).toBe(true);
      expect(failures()).toEqual([]);
      expect(timeline.actions()).toEqual(["event.late_signup_added"]);
    });
  });

  it("reinício: instância nova lê o Discord e reaplica a regra igual, sem duplicar o que a antiga faria", async () => {
    const base = await runningEvent("Reinicio");
    const before = current!;
    await before.app.close();
    current = await boot();
    discord.clearWrites();

    await current.signups.remove(base.event.id, base.confirmedA.id, staff);
    const p = await newMember();
    await current.signups.addLate({ eventId: base.event.id, userId: p.id, slotId: slot(base.event, "Healer"), actorUserId: staff });
    await drain(current.locks);

    expect(discord.locked()).toBe(true);
    expect(discord.writes).toEqual([`revoke:${base.confirmedA.discordId}`, `grant:${p.discordId}`]);
    expect(discord.canConnect(base.confirmedA.discordId)).toBe(false);
    expect(discord.canConnect(p.discordId)).toBe(true);
  });

  it("o menu entra na mesma fila: fechar e abrir pelo serviço respondem com o número de liberados", async () => {
    const base = await runningEvent("Menu fila", { locked: false });
    const result = await current!.locks.lockCall(base.event.id, CALL, true, "fechar");
    expect(result).toEqual({ allowed: 3, failed: 0 });
    expect(discord.canConnect(base.waiting.discordId)).toBe(true);
    expect(await reload(base.event).then((e) => e.status)).toBe("running");
  });

  describe("banir e desbanir reaplica a liberação só de quem está na call (TASK-111, gancho do banimento)", () => {
    it("banido numa call fechada perde a liberação; a resposta do banimento sai sem esperar o Discord", async () => {
      const base = await runningEvent("Banir na call fechada");
      discord.fail.hang.add(base.confirmedA.discordId);
      const started = Date.now();
      const outcome = await current!.members.ban(base.confirmedA.id, staff, "teste");
      expect(outcome).toMatchObject({ ok: true });
      // A resposta saiu antes da revogação: ela fica presa no Discord (prazo de 300 ms no teste).
      expect(Date.now() - started).toBeLessThan(TIMING.callTimeoutMs);
      await drain(current!.locks);
      // O Discord nunca respondeu, então a liberação continua; a falha vira uma linha na timeline e o banimento vale.
      expect(discord.canConnect(base.confirmedA.discordId)).toBe(true);
      expect(await getBanStatus(handle.db, base.confirmedA.id)).not.toBeNull();
      expect(failures()).toHaveLength(1);
      expect(failures()[0]!.details).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Motivo", value: expect.stringContaining("não respondeu") })]));
      expect(discord.canConnect(base.confirmedB.discordId)).toBe(true);
    });

    it("banido sem falha do Discord: a liberação sai e o gancho não publica nada além do que já existia", async () => {
      const base = await runningEvent("Banir sem falha");
      await current!.members.ban(base.confirmedA.id, staff, "teste");
      await drain(current!.locks);
      expect(discord.member(base.confirmedA.discordId)).toBeUndefined();
      expect(failures()).toEqual([]);
    });

    it("desbanido com inscrição ativa recupera a liberação", async () => {
      const base = await runningEvent("Desbanir com inscricao");
      await current!.members.ban(base.confirmedA.id, staff, "teste");
      await drain(current!.locks);
      expect(discord.canConnect(base.confirmedA.discordId)).toBe(false);
      expect((await current!.members.unban(base.confirmedA.id, staff)).ok).toBe(true);
      await drain(current!.locks);
      expect(discord.canConnect(base.confirmedA.discordId)).toBe(true);
    });

    it("call aberta: banir e desbanir não escrevem nada no Discord", async () => {
      const base = await runningEvent("Banir na call aberta", { locked: false });
      await current!.members.ban(base.confirmedA.id, staff, "teste");
      await drain(current!.locks);
      await current!.members.unban(base.confirmedA.id, staff);
      await drain(current!.locks);
      expect(discord.writes).toEqual([]);
      expect(discord.locked()).toBe(false);
    });

    it("dois eventos: banido perde a liberação nos dois canais", async () => {
      const first = await runningEvent("Banido em dois eventos A", { locked: true, channelId: "888000000000000011" });
      const second = await runningEvent("Banido em dois eventos B", { locked: true, channelId: "888000000000000012" });
      const person = await newMember();
      for (const ev of [first, second]) {
        const added = await current!.signups.addLate({ eventId: ev.event.id, userId: person.id, slotId: slot(ev.event, "Healer"), actorUserId: staff });
        expect(added.ok).toBe(true);
      }
      await drain(current!.locks);
      expect(discord.canConnect(person.discordId, first.channelId)).toBe(true);
      expect(discord.canConnect(person.discordId, second.channelId)).toBe(true);

      await current!.members.ban(person.id, staff, "teste");
      await drain(current!.locks);
      expect(discord.canConnect(person.discordId, first.channelId)).toBe(false);
      expect(discord.canConnect(person.discordId, second.channelId)).toBe(false);
    });

    it("falha do Discord ao tirar a liberação não desfaz o banimento e vira uma linha na timeline", async () => {
      const base = await runningEvent("Falha do Discord no banimento");
      discord.fail.revoke.add(base.confirmedA.discordId);
      const outcome = await current!.members.ban(base.confirmedA.id, staff, "teste");
      expect(outcome).toMatchObject({ ok: true });
      await drain(current!.locks);
      expect(await getBanStatus(handle.db, base.confirmedA.id)).not.toBeNull();
      expect(failures()).toHaveLength(1);
      expect(failures()[0]).toMatchObject({ target: { discordId: base.confirmedA.discordId } });
      expect(discord.writes.filter((w) => w.startsWith("revoke:"))).toEqual([`revoke:${base.confirmedA.discordId}`]);
    });
  });
});
