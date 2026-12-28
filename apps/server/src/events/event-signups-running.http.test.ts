import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { banUser, closeVoiceSession, createDb, createSession, getLedgerBalance, grantRole, insertLedgerEntry, openVoiceSession, runMigrations, schema, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto, EventSignupDto, Role } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { EventSignupsService, type EventSignupChangedEvent } from "./event-signups.service.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

/**
 * Inscrição com o evento em andamento pela API (TASK-093, PARTE 1). Contra Postgres real e o app Nest
 * de verdade: rotas, autorização, mensagens, timeline e o aviso que atualiza o embed.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de inscrição em andamento não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const timeline = new FakeTimelinePublisher();
const MISSING = "00000000-0000-4000-8000-000000000000";

describe.skipIf(!baseUrl)("inscrição com o evento em andamento HTTP (TASK-093)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let caller: string;
  let outroCaller: string;
  let staff: string;
  let membro: string;
  let outro: string;
  let membroId: string;
  let outroId: string;
  let alvoId: string;
  let banidoId: string;
  let callerId: string;
  let templateId: string;
  const changes: EventSignupChangedEvent[] = [];

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_signups_running`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: target.toString(),
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      PUBLIC_URL,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    app.get(EventSignupsService).onSignupChanged((e) => void changes.push(e));

    [caller, outroCaller, staff, membro, outro] = await Promise.all([
      login("930000000000000001", ["member", "caller"]),
      login("930000000000000002", ["member", "caller"]),
      login("930000000000000003", ["member", "staff"]),
      login("930000000000000004", ["member"]),
      login("930000000000000005", ["member"]),
    ]);
    callerId = await userId("930000000000000001");
    membroId = await userId("930000000000000004");
    outroId = await userId("930000000000000005");
    alvoId = await userId("930000000000000006");
    banidoId = await userId("930000000000000007");
    const roles = (await http().get("/api/event-roles").set("Cookie", staff)).body.roles as { id: string; name: string }[];
    const template = await send("post", "/api/event-templates", staff, {
      name: "Em andamento",
      minPartySize: 1,
      maxPartySize: null,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: 0, buffunfaMax: 0 },
      ],
    });
    templateId = template.body.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    changes.length = 0;
  });

  async function login(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return `ah_session=${token}`;
  }

  const alvoDiscordId = "930000000000000006";
  const userId = async (discordId: string) => (await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` })).id;
  const http = () => request(app.getHttpServer());
  const send = (method: "post" | "patch" | "delete", path: string, cookie: string | null, body: object = {}, origin = PUBLIC_URL) => {
    const req = http()[method](path).set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return req.send(body);
  };
  const balance = (id: string) => getLedgerBalance(handle.db, id, "buffunfa");

  /** Membro novo por caso: saldo e inscrição não se misturam com os outros testes que compartilham os usuários fixos. */
  let seq = 0;
  async function freshMember(buffunfa: bigint) {
    const discordId = `93900000000000${String(++seq).padStart(4, "0")}`;
    const cookie = await login(discordId, ["member"]);
    const id = await userId(discordId);
    if (buffunfa > 0n) await giveBuffunfa(id, buffunfa);
    return { cookie, id, discordId };
  }

  /** Canal de voz do evento (o bot cria no início; o teste põe um direto no banco). */
  const callOf = async (eventId: string) => {
    const channel = `call-93-${eventId.slice(0, 8)}`;
    await handle.db.update(schema.events).set({ voiceChannelId: channel }).where(eq(schema.events.id, eventId));
    return channel;
  };
  /** Pessoa entra na call agora: sessão de voz aberta no canal do evento. */
  const enterCall = (discordId: string, channel: string) => openVoiceSession(handle.db, { discordUserId: discordId, channelId: channel, at: new Date(Date.now() - 60_000) });
  /** Pessoa sai da call agora. */
  const leaveCall = (discordId: string) => closeVoiceSession(handle.db, discordId, new Date());
  /** Login de staff/admin/caller+staff com o id do Discord conhecido. */
  const loginAs = async (discordId: string, roles: Role[]) => ({ cookie: await login(discordId, roles), id: await userId(discordId), discordId });
  const giveBuffunfa = (id: string, amount: bigint) => insertLedgerEntry(handle.db, { userId: id, currency: "buffunfa", amount, kind: "adjustment", memo: "saldo do teste" });

  /** Evento com taxa, aberto, Tank (1) e Healer (2) pelo caminho do painel. */
  async function openPaidEvent(name: string, entryFee = "10") {
    const created = await send("post", "/api/events", caller, { templateId, name });
    const event = created.body as EventDto;
    expect((await send("patch", `/api/events/${event.id}/entry-fee`, caller, { entryFee })).status).toBe(200);
    expect((await send("post", `/api/events/${event.id}/transitions/open`, caller)).status).toBe(200);
    return { event, tank: event.roles.find((r) => r.name === "Tank")!, healer: event.roles.find((r) => r.name === "Healer")! };
  }

  const join = (cookie: string, eventId: string, slotId: string) => send("post", `/api/events/${eventId}/signups`, cookie, { slotId });
  const start = (eventId: string) => send("post", `/api/events/${eventId}/transitions/start`, caller);
  const list = async (cookie: string, eventId: string) => (await http().get(`/api/events/${eventId}/signups`).set("Cookie", cookie)).body.signups as (EventSignupDto & { chargeOnAccept?: boolean })[];
  const signupOf = async (cookie: string, eventId: string, uid: string) => (await list(cookie, eventId)).find((s) => s.userId === uid && s.status !== "cancelled");

  /** Evento em andamento com titular na Tank (membro) e Healer livre, taxa 10. */
  async function runningWithHolder(name: string) {
    const { event, tank, healer } = await openPaidEvent(name);
    await giveBuffunfa(membroId, 100n);
    await giveBuffunfa(outroId, 100n);
    await giveBuffunfa(alvoId, 100n);
    expect((await join(membro, event.id, tank.id)).status).toBe(200);
    expect((await start(event.id)).status).toBe(200);
    timeline.clear(); // o setup (abrir e iniciar) publica por conta própria; o teste olha só o que ele fizer
    return { event, tank, healer };
  }

  describe("troca de role (item 1)", () => {
    it("o dono troca um confirmado de role sem cobrar, publica na timeline e avisa o embed", async () => {
      const { event, healer } = await runningWithHolder("Troca pela API");
      const before = await balance(membroId);
      const res = await send("patch", `/api/events/${event.id}/signups/${membroId}`, caller, { target: "role", slotId: healer.id });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ roleName: "Healer", status: "confirmed", decidedByUserId: callerId });
      expect(await balance(membroId)).toBe(before);
      const entry = timeline.only("event.signup_role_changed");
      expect(entry.actor).toMatchObject({ kind: "user", userId: callerId });
      expect(entry.target).toMatchObject({ id: membroId });
      expect(entry.details).toEqual(expect.arrayContaining([{ name: "Antes", value: "Tank (confirmado)" }, { name: "Depois", value: "Healer" }]));
      expect(entry.recordId).toBe(res.body.id);
      expect(changes.map((c) => c.change)).toContain("move");
    });

    it("recusa confirmado indo para a espera com o evento em andamento, sem publicar nada", async () => {
      const { event } = await runningWithHolder("Sem espera pela API");
      const res = await send("patch", `/api/events/${event.id}/signups/${membroId}`, caller, { target: "waitlist" });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/tir/i);
      expect(timeline.entries).toEqual([]);
    });

    it("role lotada em andamento usa a mensagem que sugere abrir vaga", async () => {
      const { event, tank, healer } = await openPaidEvent("Lotada pela API");
      expect((await join(membro, event.id, tank.id)).status).toBe(200);
      expect((await join(outro, event.id, healer.id)).status).toBe(200);
      await giveBuffunfa(outroId, 100n);
      expect((await start(event.id)).status).toBe(200);
      const res = await send("patch", `/api/events/${event.id}/signups/${outroId}`, caller, { target: "role", slotId: tank.id });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe("Essa role está lotada. Abra mais uma vaga nela ou tire alguém antes.");
    });
  });

  describe("aceite da espera (item 2 e 3)", () => {
    it("dá vaga livre a quem está na espera, cobra a taxa de novo e avisa a timeline com o valor", async () => {
      const { event, tank } = await openPaidEvent("Aceite pela API");
      await giveBuffunfa(membroId, 100n);
      await giveBuffunfa(outroId, 100n);
      expect((await join(membro, event.id, tank.id)).status).toBe(200);
      const queued = await join(outro, event.id, tank.id);
      expect(queued.body.status).toBe("waitlist");
      expect((await start(event.id)).status).toBe(200);
      expect((await send("delete", `/api/events/${event.id}/signups/${membroId}`, caller)).status).toBe(200);
      timeline.clear();
      const before = await balance(outroId);
      const res = await send("patch", `/api/events/${event.id}/signups/${outroId}`, caller, { target: "role", slotId: tank.id });
      expect(res.status).toBe(200);
      expect(await balance(outroId)).toBe(before - 10n);
      const entry = timeline.only("event.signup_accepted");
      expect(entry.details).toEqual(expect.arrayContaining([{ name: "Taxa de entrada", value: "10 BUF" }]));
      expect(entry.recordId).toBe(res.body.id);
    });

    it("saldo insuficiente recusa com mensagem sem o saldo nem o quanto falta", async () => {
      const { event, tank } = await openPaidEvent("Sem saldo pela API");
      await giveBuffunfa(membroId, 100n);
      const pobre = await freshMember(10n);
      expect((await join(membro, event.id, tank.id)).status).toBe(200);
      expect((await join(pobre.cookie, event.id, tank.id)).body.status).toBe("waitlist");
      expect((await start(event.id)).status).toBe(200);
      await insertLedgerEntry(handle.db, { userId: pobre.id, currency: "buffunfa", amount: -10n, kind: "adjustment", memo: "gasto do teste" });
      expect((await send("delete", `/api/events/${event.id}/signups/${membroId}`, caller)).status).toBe(200);
      timeline.clear();
      const res = await send("patch", `/api/events/${event.id}/signups/${pobre.id}`, caller, { target: "role", slotId: tank.id });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe("Essa pessoa não tem Buffunfa suficiente para a taxa de 10 BUF.");
      expect(res.text).not.toMatch(/Faltam|saldo/i);
      expect(timeline.entries).toEqual([]);
    });
  });

  describe("banimento e movimentos com o evento em andamento (TASK-093, servidor)", () => {
    it("recusa aceitar da espera quem foi banido: 403 com o motivo, sem cobrar e sem publicar", async () => {
      const { event, tank } = await openPaidEvent("Aceite banido pela API");
      const titular = await freshMember(100n);
      const espera = await freshMember(100n);
      expect((await join(titular.cookie, event.id, tank.id)).status).toBe(200);
      expect((await join(espera.cookie, event.id, tank.id)).body.status).toBe("waitlist");
      expect((await start(event.id)).status).toBe(200);
      expect((await send("delete", `/api/events/${event.id}/signups/${titular.id}`, caller)).status).toBe(200);
      await banUser(handle.db, { userId: espera.id, actorId: callerId, reason: "teste de aceite" });
      timeline.clear();
      const before = await balance(espera.id);
      const res = await send("patch", `/api/events/${event.id}/signups/${espera.id}`, caller, { target: "role", slotId: tank.id });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe("Esta conta está banida e não pode se inscrever em eventos. Motivo: teste de aceite");
      expect(await balance(espera.id)).toBe(before);
      expect((await signupOf(caller, event.id, espera.id))?.status).toBe("waitlist");
      expect(timeline.entries).toEqual([]);
    });

    it("troca de role de confirmado banido continua permitida", async () => {
      const { event, tank, healer } = await openPaidEvent("Troca de banido pela API");
      const titular = await freshMember(100n);
      expect((await join(titular.cookie, event.id, tank.id)).status).toBe(200);
      expect((await start(event.id)).status).toBe(200);
      await banUser(handle.db, { userId: titular.id, actorId: callerId, reason: "teste de troca" });
      const res = await send("patch", `/api/events/${event.id}/signups/${titular.id}`, caller, { target: "role", slotId: healer.id });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ roleName: "Healer", status: "confirmed" });
    });
  });

  describe("adição de membro não inscrito (item 4)", () => {
    it("o dono adiciona alguém pelo painel: cobra, grava presença, publica e avisa o embed", async () => {
      const { event, healer } = await runningWithHolder("Adição pela API");
      const novo = await freshMember(100n);
      await enterCall(novo.discordId, await callOf(event.id));
      const res = await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: novo.id, slotId: healer.id });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ userId: novo.id, roleName: "Healer", status: "confirmed" });
      expect(await balance(novo.id)).toBe(90n);
      const entry = timeline.only("event.late_signup_added");
      expect(entry.actor).toMatchObject({ kind: "user", userId: callerId });
      expect(entry.target).toMatchObject({ id: novo.id });
      expect(entry.details?.map((d) => d.name)).toEqual(["Evento", "Role", "Presença conta a partir de", "Taxa de entrada"]);
      expect(entry.recordId).toBe(res.body.id);
      expect(changes.map((c) => c.change)).toContain("join");
    });

    it("recusa banido, membro que não existe, quem já está inscrito e role lotada", async () => {
      const { event, tank, healer } = await runningWithHolder("Recusas pela API");
      await enterCall(alvoDiscordId, await callOf(event.id));
      await banUser(handle.db, { userId: banidoId, actorId: callerId, reason: "teste" });
      await giveBuffunfa(banidoId, 100n);
      const banned = await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: banidoId, slotId: healer.id });
      expect(banned.status).toBe(403);
      expect(await balance(banidoId)).toBe(100n);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: MISSING, slotId: healer.id })).status).toBe(404);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: membroId, slotId: healer.id })).status).toBe(409);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: alvoId, slotId: tank.id })).body.message).toBe(
        "Essa role está lotada. Abra mais uma vaga nela ou tire alguém antes.",
      );
      expect(timeline.entries.map((e) => e.action)).toEqual([]);
    });

    it("sem saldo recusa e não publica nada", async () => {
      const { event, healer } = await runningWithHolder("Sem saldo na adição");
      const pobre = await freshMember(3n);
      await enterCall(pobre.discordId, await callOf(event.id));
      const res = await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: pobre.id, slotId: healer.id });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe("Essa pessoa não tem Buffunfa suficiente para a taxa de 10 BUF.");
      expect(res.text).not.toMatch(/Faltam|saldo|3 BUF/i);
      expect(timeline.entries).toEqual([]);
    });

    it("o corpo é validado: sem userId ou com role inválida vira 400", async () => {
      const { event, healer } = await runningWithHolder("Corpo inválido");
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { slotId: healer.id })).status).toBe(400);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: alvoId, slotId: "healer" })).status).toBe(400);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: "me", slotId: healer.id })).status).toBe(400);
    });

    it("fora do evento em andamento a adição é recusada", async () => {
      const { event, healer } = await openPaidEvent("Adição com evento aberto");
      const res = await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: alvoId, slotId: healer.id });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/em andamento/);
    });
  });

  describe("tirar inscrito (item 5)", () => {
    it("o dono tira um confirmado: sem devolver taxa, publica na timeline e avisa o embed", async () => {
      const { event } = await runningWithHolder("Tirar pela API");
      const before = await balance(membroId);
      const res = await send("delete", `/api/events/${event.id}/signups/${membroId}`, caller);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("cancelled");
      expect(await balance(membroId)).toBe(before);
      const entry = timeline.only("event.signup_removed");
      expect(entry.actor).toMatchObject({ kind: "user", userId: callerId });
      expect(entry.target).toMatchObject({ id: membroId });
      expect(entry.details).toEqual(expect.arrayContaining([{ name: "Antes", value: "Tank (confirmado)" }]));
      expect(changes.map((c) => c.change)).toContain("remove");
    });

    it("sair pelo próprio botão ainda funciona e a rota /signups/me não cai em :userId", async () => {
      const { event, healer } = await openPaidEvent("Sair continua funcionando");
      await giveBuffunfa(membroId, 100n);
      expect((await join(membro, event.id, healer.id)).status).toBe(200);
      const left = await send("delete", `/api/events/${event.id}/signups/me`, membro);
      expect(left.status).toBe(200);
      expect(left.body.status).toBe("cancelled");
    });

    it("antes do início a retirada é recusada com a mensagem de status", async () => {
      const { event, healer } = await openPaidEvent("Retirada antes do início");
      expect((await join(membro, event.id, healer.id)).status).toBe(200);
      timeline.clear();
      const res = await send("delete", `/api/events/${event.id}/signups/${membroId}`, caller);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/em andamento/);
      expect(timeline.entries).toEqual([]);
    });
  });

  describe("quem pode mexer (item 10)", () => {
    it("membro comum, outro caller e sem sessão não mexem na lista de quem já está em andamento", async () => {
      const { event, healer } = await runningWithHolder("Autorização");
      const body = { userId: alvoId, slotId: healer.id };
      for (const cookie of [membro, outroCaller]) {
        const add = await send("post", `/api/events/${event.id}/signups/late`, cookie, body);
        expect(add.status).toBe(403);
        expect(add.text).not.toContain("Autorização");
        const drop = await send("delete", `/api/events/${event.id}/signups/${membroId}`, cookie);
        expect(drop.status).toBe(403);
        const move = await send("patch", `/api/events/${event.id}/signups/${membroId}`, cookie, { target: "role", slotId: healer.id });
        expect(move.status).toBe(403);
      }
      expect((await send("post", `/api/events/${event.id}/signups/late`, null, body)).status).toBe(401);
      expect((await send("delete", `/api/events/${event.id}/signups/${membroId}`, null)).status).toBe(401);
      expect(timeline.entries).toEqual([]);
      expect((await signupOf(membro, event.id, membroId))!.status).toBe("confirmed");
    });

    it("staff também pode, e a origem errada é recusada", async () => {
      const { event, healer } = await runningWithHolder("Staff");
      expect((await send("post", `/api/events/${event.id}/signups/late`, staff, { userId: alvoId, slotId: healer.id })).status).toBe(200);
      expect((await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: outroId, slotId: healer.id }, "https://evil.example")).status).toBe(403);
    });

    it("evento arquivado continua recusado", async () => {
      const { event, healer } = await runningWithHolder("Arquivado");
      expect((await send("post", `/api/events/${event.id}/transitions/finish`, caller)).status).toBe(200);
      expect((await send("post", `/api/events/${event.id}/transitions/archive`, caller)).status).toBe(200);
      const res = await send("post", `/api/events/${event.id}/signups/late`, caller, { userId: alvoId, slotId: healer.id });
      expect(res.status).toBe(409);
    });
  });

  describe("timeline que falha (T6)", () => {
    it("publicador que lança não derruba a tirada: a operação fica gravada", async () => {
      const { event } = await runningWithHolder("Timeline quebrada");
      const broken = new EventSignupsService(handle, { publish: () => { throw new Error("discord fora do ar"); } });
      const result = await broken.remove(event.id, membroId, callerId);
      expect(result).toMatchObject({ ok: true, signup: { status: "cancelled" } });
      expect((await signupOf(caller, event.id, membroId))).toBeUndefined();
    });
  });

  describe("lista para o painel (chargeOnAccept)", () => {
    it("o dono vê se aceitar cobra na espera; quem só lê não recebe o campo", async () => {
      const { event, tank } = await openPaidEvent("Lista com cobrança");
      await giveBuffunfa(membroId, 100n);
      await giveBuffunfa(outroId, 100n);
      expect((await join(membro, event.id, tank.id)).status).toBe(200);
      expect((await join(outro, event.id, tank.id)).body.status).toBe("waitlist");
      expect((await start(event.id)).status).toBe(200);
      const asOwner = (await list(caller, event.id)).find((s) => s.userId === outroId)!;
      expect(asOwner.chargeOnAccept).toBe(true);
      const asMember = (await list(membro, event.id)).find((s) => s.userId === outroId)!;
      expect(asMember).not.toHaveProperty("chargeOnAccept");
      const confirmed = (await list(caller, event.id)).find((s) => s.userId === membroId)!;
      expect(confirmed).not.toHaveProperty("chargeOnAccept");
    });
  });

  describe("busca de quem adicionar (GET /signups/candidates, TASK-093)", () => {
    const search = (cookie: string | null, eventId: string, q: string | undefined) => {
      const req = http().get(`/api/events/${eventId}/signups/candidates`);
      if (cookie) req.set("Cookie", cookie);
      return q === undefined ? req : req.query({ q });
    };

    /** Membro com o nome do Discord escolhido, para a busca achar pelo que o teste decidiu. */
    async function namedMember(name: string, buffunfa: bigint, nick: string | null = null) {
      const m = await freshMember(buffunfa);
      await handle.db.update(schema.users).set({ discordUsername: name, gameNick: nick }).where(eq(schema.users.id, m.id));
      return m;
    }

    it("só o dono e a staff buscam; membro, outro caller e sem sessão recebem recusa antes de qualquer estado", async () => {
      const { event } = await openPaidEvent("Busca autorização");
      // Evento ainda aberto: se a permissão viesse depois do estado, o dono levaria 409 e os outros também.
      for (const cookie of [membro, outroCaller]) {
        const res = await search(cookie, event.id, "hcand");
        expect(res.status).toBe(403);
        expect(res.text).not.toContain("Busca autorização");
      }
      expect((await search(null, event.id, "hcand")).status).toBe(401);
      expect((await search(caller, event.id, "hcand")).status).toBe(409);
      expect((await search(staff, event.id, "hcand")).status).toBe(409);
    });

    it("com o evento em andamento, o dono e a staff recebem a lista", async () => {
      const { event } = await runningWithHolder("Busca dono e staff");
      await namedMember("hcand93dono", 100n);
      expect((await search(caller, event.id, "hcand93dono")).status).toBe(200);
      expect((await search(staff, event.id, "hcand93dono")).status).toBe(200);
    });

    it("q precisa de 2 a 64 caracteres depois do trim", async () => {
      const { event } = await runningWithHolder("Busca q");
      for (const q of ["", "a", "   a   ", "x".repeat(65)]) expect((await search(caller, event.id, q)).status).toBe(400);
      expect((await search(caller, event.id, undefined)).status).toBe(400);
      expect((await search(caller, event.id, "  ab  ")).status).toBe(200);
    });

    it("sem banidos e sem quem já está inscrito neste evento; quem foi tirado volta a aparecer", async () => {
      const { event, healer } = await openPaidEvent("Busca exclusões");
      const ativo = await namedMember("hex93ativo", 100n);
      const banido = await namedMember("hex93banido", 100n);
      const tirado = await namedMember("hex93tirado", 100n);
      expect((await send("post", `/api/events/${event.id}/signups`, ativo.cookie, { slotId: healer.id })).status).toBe(200);
      expect((await send("post", `/api/events/${event.id}/signups`, tirado.cookie, { slotId: healer.id })).status).toBe(200);
      await banUser(handle.db, { userId: banido.id, actorId: callerId, reason: "teste" });
      expect((await send("post", `/api/events/${event.id}/transitions/start`, caller)).status).toBe(200);
      expect((await send("delete", `/api/events/${event.id}/signups/${tirado.id}`, caller)).status).toBe(200);
      const achados = (await search(staff, event.id, "hex93")).body.candidates.map((c: { userId: string }) => c.userId);
      expect(achados).toEqual([tirado.id]);
    });

    it("o termo casa com o nick aprovado e com o nome do Discord, e % e _ são texto", async () => {
      const { event } = await runningWithHolder("Busca curinga");
      const nick = await namedMember("zz93conta", 0n, "Hcand93Nick");
      await namedMember("hcand93wild%x", 0n);
      await namedMember("hcand93wildYx", 0n);
      const porNick = (await search(staff, event.id, "hcand93nick")).body.candidates.map((c: { userId: string }) => c.userId);
      expect(porNick).toEqual([nick.id]);
      // `%` é texto: "%x" acha o nome que contém "%x" de verdade, e não tudo que termina em x.
      const pct = (await search(staff, event.id, "%x")).body.candidates.map((c: { name: string }) => c.name);
      expect(pct).toEqual(["hcand93wild%x"]);
      const lit = (await search(staff, event.id, "wild%")).body.candidates.map((c: { name: string }) => c.name);
      expect(lit).toEqual(["hcand93wild%x"]);
      expect((await search(staff, event.id, "%%")).body.candidates).toEqual([]);
    });

    it("chargeOnAdd: quem nunca pagou ou teve a taxa estornada paga de novo; quem foi tirado com taxa aberta não", async () => {
      const { event, healer } = await openPaidEvent("Busca cobrança");
      const novo = await namedMember("hchg93novo", 100n);
      const tirado = await namedMember("hchg93pagou", 100n);
      const saiu = await namedMember("hchg93saiu", 100n);
      expect((await send("post", `/api/events/${event.id}/signups`, tirado.cookie, { slotId: healer.id })).status).toBe(200);
      expect((await send("post", `/api/events/${event.id}/signups`, saiu.cookie, { slotId: healer.id })).status).toBe(200);
      expect((await send("delete", `/api/events/${event.id}/signups/me`, saiu.cookie)).status).toBe(200);
      expect((await send("post", `/api/events/${event.id}/transitions/start`, caller)).status).toBe(200);
      expect((await send("delete", `/api/events/${event.id}/signups/${tirado.id}`, caller)).status).toBe(200);
      const porId = Object.fromEntries((await search(staff, event.id, "hchg93")).body.candidates.map((c: { userId: string; chargeOnAdd: boolean }) => [c.userId, c.chargeOnAdd]));
      expect(porId).toEqual({ [novo.id]: true, [tirado.id]: false, [saiu.id]: true });
    });

    it("chaves exatas: topo { candidates } e item { userId, name, chargeOnAdd }, sem saldo nem papel nem id do Discord", async () => {
      const { event } = await runningWithHolder("Busca chaves");
      const m = await namedMember("hcand93chaves", 42n, "Hcand93Chaves");
      const res = await search(staff, event.id, "hcand93chaves");
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(["candidates"]);
      expect(res.body.candidates).toEqual([{ userId: m.id, name: "Hcand93Chaves", chargeOnAdd: true }]);
      expect(Object.keys(res.body.candidates[0]).sort()).toEqual(["chargeOnAdd", "name", "userId"]);
      expect(res.text).not.toMatch(/balance|saldo|discord|roles|role|930000000/i);
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("limite de 10 e ordem pelo nome", async () => {
      const { event } = await runningWithHolder("Busca limite");
      for (let i = 12; i >= 1; i--) await namedMember(`hcand93lote${String(i).padStart(2, "0")}`, 0n);
      const nomes = (await search(staff, event.id, "hcand93lote")).body.candidates.map((c: { name: string }) => c.name);
      expect(nomes).toHaveLength(10);
      expect(nomes[0]).toBe("hcand93lote01");
    });
  });

  describe("regra da call: quem o caller pode adicionar (TASK-093)", () => {
    const addLate = (cookie: string, eventId: string, userId: string, slotId: string) => send("post", `/api/events/${eventId}/signups/late`, cookie, { userId, slotId });
    const FORA = "Só a staff adiciona quem não está na call do evento.";

    /** Membro com nome controlado, para a busca achar pelo que o teste decidiu. */
    async function named(name: string, buffunfa = 0n) {
      const m = await freshMember(buffunfa);
      await handle.db.update(schema.users).set({ discordUsername: name }).where(eq(schema.users.id, m.id));
      return m;
    }

    it("caller com a pessoa na call: entra, cobra uma vez e publica", async () => {
      const { event, healer } = await runningWithHolder("Call dentro");
      const channel = await callOf(event.id);
      const pessoa = await freshMember(100n);
      await enterCall(pessoa.discordId, channel);
      const res = await addLate(caller, event.id, pessoa.id, healer.id);
      expect(res.status).toBe(200);
      expect(await balance(pessoa.id)).toBe(90n);
      expect(timeline.only("event.late_signup_added").target).toMatchObject({ id: pessoa.id });
      // Clique repetido: já inscrito, sem segunda cobrança.
      expect((await addLate(caller, event.id, pessoa.id, healer.id)).status).toBe(409);
      expect(await balance(pessoa.id)).toBe(90n);
    });

    it("caller com a pessoa fora da call: 403 com a frase, sem cobrar e sem publicar", async () => {
      const { event, healer } = await runningWithHolder("Call fora");
      await callOf(event.id);
      const pessoa = await freshMember(100n);
      const res = await addLate(caller, event.id, pessoa.id, healer.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(FORA);
      expect(await balance(pessoa.id)).toBe(100n);
      expect(timeline.entries).toEqual([]);
    });

    it("saiu da call entre buscar e adicionar: 403, sem cobrança", async () => {
      const { event, healer } = await runningWithHolder("Call saiu");
      const channel = await callOf(event.id);
      const pessoa = await named("hcallsaiu93", 100n);
      await enterCall(pessoa.discordId, channel);
      const busca = await http().get(`/api/events/${event.id}/signups/candidates?q=hcallsaiu93`).set("Cookie", caller);
      expect(busca.body.candidates.map((c: { userId: string }) => c.userId)).toEqual([pessoa.id]);
      await leaveCall(pessoa.discordId);
      const res = await addLate(caller, event.id, pessoa.id, healer.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(FORA);
      expect(await balance(pessoa.id)).toBe(100n);
    });

    it("caller que também é staff adiciona quem está fora da call", async () => {
      const { event, healer } = await runningWithHolder("Caller staff");
      await callOf(event.id);
      const chefe = await loginAs("930000000000000010", ["member", "caller", "staff"]);
      const pessoa = await freshMember(100n);
      expect((await addLate(chefe.cookie, event.id, pessoa.id, healer.id)).status).toBe(200);
      expect(await balance(pessoa.id)).toBe(90n);
    });

    it("staff e admin adicionam quem está fora da call", async () => {
      const { event, healer } = await runningWithHolder("Staff e admin fora");
      await callOf(event.id);
      const admin = await loginAs("930000000000000011", ["member", "admin"]);
      const pessoa = await freshMember(100n);
      const pessoa2 = await freshMember(100n);
      expect((await addLate(staff, event.id, pessoa.id, healer.id)).status).toBe(200);
      expect((await addLate(admin.cookie, event.id, pessoa2.id, healer.id)).status).toBe(200);
      expect(await balance(pessoa2.id)).toBe(90n);
    });

    it("candidatos: o caller só vê quem está na call; staff e admin veem todos", async () => {
      const { event } = await runningWithHolder("Candidatos por papel");
      const channel = await callOf(event.id);
      const dentro = await named("hpapel93dentro");
      const fora = await named("hpapel93fora");
      await enterCall(dentro.discordId, channel);
      const admin = await loginAs("930000000000000011", ["member", "admin"]);
      const ids = async (cookie: string) => ((await http().get(`/api/events/${event.id}/signups/candidates?q=hpapel93`).set("Cookie", cookie)).body.candidates as { userId: string }[]).map((c) => c.userId).sort();
      expect(await ids(caller)).toEqual([dentro.id]);
      expect(await ids(staff)).toEqual([dentro.id, fora.id].sort());
      expect(await ids(admin.cookie)).toEqual([dentro.id, fora.id].sort());
    });

    it("evento sem canal: o caller recebe lista vazia, sem erro", async () => {
      const { event } = await runningWithHolder("Sem canal");
      await named("hsemcanal93");
      const res = await http().get(`/api/events/${event.id}/signups/candidates?q=hsemcanal93`).set("Cookie", caller);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ candidates: [] });
    });
  });
});
