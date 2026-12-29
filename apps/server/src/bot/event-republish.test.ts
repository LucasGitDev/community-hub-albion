import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, findEventPublication, grantRole, listEventPublications, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { EVENT_JOIN_BUTTON, EVENT_LEAVE_BUTTON, formatEventCode, type EventDto, type EventTransition, type Role } from "@albion-hub/shared";
import { ChannelType, ComponentType, Client } from "discord.js";
import { sql } from "drizzle-orm";
import { MessageComponentDiscovery } from "necord";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import { EVENT_COMMAND_REPLIES } from "../domain/event-voice.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { AccountService } from "../members/account.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import type { MessagePayload } from "./embed-message.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EventSignupInteractions, type EventButtonInteraction } from "./event-signup.interactions.js";
import { EventCommand, EventRepublishOptions, type EventCommandInteraction } from "./event.command.js";
import { DISCORD_EVENTS_CHANNEL_ID, DiscordJsEventsChannelGateway, EVENTS_CHANNEL_GATEWAY } from "./events-channel.gateway.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: a republicação do evento não pode ser pulada");

const GUILD = "700000000000000000";
const MAIN = "710000000000000001";
const ALLIES = "710000000000000002";
const NEWS = "710000000000000003";
const VOICE = "710000000000000004";
const FOREIGN = "710000000000000005";
const UNKNOWN = "710000000000000009";
const MISSING = "00000000-0000-4000-8000-000000000000";

const discordError = (code: number) => Object.assign(new Error(`Discord ${code}`), { code });

/** Client do discord.js em memória: canais com as mensagens dentro, e falhas configuráveis por canal. */
function fakeDiscord() {
  const messages = new Map<string, Map<string, MessagePayload>>();
  const fail = { post: new Map<string, number>(), edit: new Map<string, number>() };
  const channels = new Map<string, { type: ChannelType; guildId: string }>();
  /** Espera antes de postar; o teste de corrida usa para os dois comandos postarem antes de gravar. */
  const hooks: { beforeSend?: () => Promise<void> } = {};
  let seq = 0;
  const of = (channelId: string) => {
    let box = messages.get(channelId);
    if (!box) messages.set(channelId, (box = new Map()));
    return box;
  };
  const client = {
    channels: {
      async fetch(channelId: string) {
        const info = channels.get(channelId);
        if (!info) throw discordError(10003);
        return {
          ...info,
          async send(payload: MessagePayload) {
            await hooks.beforeSend?.();
            const code = fail.post.get(channelId);
            if (code) throw discordError(code);
            const id = `msg-${++seq}`;
            of(channelId).set(id, payload);
            return { id };
          },
          messages: {
            async edit(id: string, payload: MessagePayload) {
              const code = fail.edit.get(channelId);
              if (code) throw discordError(code);
              if (!of(channelId).has(id)) throw discordError(10008);
              of(channelId).set(id, payload);
            },
            async delete(id: string) {
              of(channelId).delete(id);
            },
          },
        };
      },
    },
  };
  return {
    client,
    fail,
    hooks,
    reset() {
      messages.clear();
      fail.post.clear();
      fail.edit.clear();
      delete hooks.beforeSend;
      channels.clear();
      for (const id of [MAIN, ALLIES]) channels.set(id, { type: ChannelType.GuildText, guildId: GUILD });
      channels.set(NEWS, { type: ChannelType.GuildAnnouncement, guildId: GUILD });
      channels.set(VOICE, { type: ChannelType.GuildVoice, guildId: GUILD });
      channels.set(FOREIGN, { type: ChannelType.GuildText, guildId: "799999999999999999" });
    },
    remove: (channelId: string) => channels.delete(channelId),
    /** Mensagens que estão no canal agora. */
    in: (channelId: string) => [...of(channelId).values()],
    ids: (channelId: string) => [...of(channelId).keys()],
    drop: (channelId: string) => of(channelId).clear(),
  };
}

const interaction = (discordId: string, guildId: string | null = GUILD) =>
  ({
    guildId,
    user: { id: discordId },
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  }) satisfies EventCommandInteraction;

const buttonClick = (discordId: string) =>
  ({
    user: { id: discordId, username: `u${discordId.slice(-4)}`, globalName: null, avatar: null },
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  }) satisfies EventButtonInteraction;

const answer = (i: { editReply: { mock: { calls: unknown[][] } } }) => (i.editReply.mock.calls.at(-1)?.[0] as { content: string } | undefined)?.content;

const field = (payload: MessagePayload | undefined, prefix: string) => payload?.embeds[0]!.fields.find((f) => f.name.startsWith(prefix))?.value;
/** Botões da mensagem. Os de link (TASK-110) não têm `custom_id`; estes testes só leem botões de ação. */
const buttons = (payload: MessagePayload | undefined) => (payload?.components.flatMap((row) => row.components) ?? []) as { label: string; custom_id: string; disabled?: boolean }[];
/** Parâmetros que o Necord tira do custom id do botão que está **na mensagem**. */
function params(payload: MessagePayload, label: string, pattern: string): Record<string, string> {
  const customId = buttons(payload).find((b) => b.label.startsWith(label))!.custom_id;
  const match = new MessageComponentDiscovery({ type: ComponentType.Button, customId: pattern } as never).matcher(`${ComponentType.Button}_${customId}`);
  if (!match) throw new Error(`custom id ${customId} não casa com ${pattern}`);
  return (match as { params: Record<string, string> }).params;
}

describe.skipIf(!baseUrl)("republicar o embed do evento em outro canal (TASK-062, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let signups: EventSignupsService;
  let embeds: EventEmbedService;
  let clicks: EventSignupInteractions;
  let command: EventCommand;
  let close: () => Promise<void>;
  let templateId: string;
  let owner: string;
  let ownerDiscordId: string;
  let seq = 0;
  const discord = fakeDiscord();
  const timeline = new FakeTimelinePublisher();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_republish`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    discord.reset();
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventsService,
        EventSignupsService,
        EventEmbedService,
        EventSignupInteractions,
        EventCommand,
        AccountService,
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: Client, useValue: discord.client },
        { provide: DISCORD_GUILD_ID, useValue: GUILD },
        { provide: DISCORD_EVENTS_CHANNEL_ID, useValue: () => MAIN },
        { provide: EVENTS_CHANNEL_GATEWAY, useClass: DiscordJsEventsChannelGateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    signups = moduleRef.get(EventSignupsService);
    embeds = moduleRef.get(EventEmbedService);
    clicks = moduleRef.get(EventSignupInteractions);
    command = moduleRef.get(EventCommand);
    close = () => app.close();

    ownerDiscordId = "720000000000000001";
    owner = await user(ownerDiscordId, ["member", "caller"]);
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template da republicação",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 3, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    discord.reset();
    timeline.clear();
  });

  async function user(discordId: string, roles: Role[]) {
    const row = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-4)}` });
    for (const role of roles) await grantRole(handle.db, row.id, role);
    return row.id;
  }

  const newUser = async (roles: Role[] = ["member"]) => {
    const discordId = `72000000000000${String(++seq + 10).padStart(4, "0")}`;
    return { id: await user(discordId, roles), discordId };
  };

  async function move(eventId: string, ...transitions: EventTransition[]) {
    for (const transition of transitions) {
      const result = await events.transition(eventId, transition, owner);
      if (!result.ok) throw new Error(`não fez ${transition}`);
    }
  }

  /** Evento do owner, aberto (ou só em rascunho); abrir publica a original pelo hook. */
  async function newEvent(name: string, open = true): Promise<{ event: EventDto; tank: string; healer: string }> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    if (open) await move(created.event.id, "open");
    const event = (await events.get(created.event.id))!;
    return { event, tank: event.roles.find((r) => r.name === "Tank")!.id, healer: event.roles.find((r) => r.name === "Healer")!.id };
  }

  async function republish(event: EventDto, channelId: string, discordId = ownerDiscordId, query: string | undefined = formatEventCode(event.code)) {
    const i = interaction(discordId);
    await command.onRepublish([i], { canal: { id: channelId, name: "aliados" }, evento: query });
    return answer(i);
  }

  /** As três mensagens (original e duas cópias), cada uma única no seu canal. */
  const all = () => [MAIN, ALLIES, NEWS].map((channelId) => {
    expect(discord.in(channelId)).toHaveLength(1);
    return discord.in(channelId)[0]!;
  });
  const same = () => {
    const [main, ...copies] = all();
    for (const copy of copies) expect(copy).toEqual(main);
    return main!;
  };

  async function published(name: string) {
    const ready = await newEvent(name);
    await republish(ready.event, ALLIES);
    await republish(ready.event, NEWS);
    return ready;
  }

  it("o comando registra `canal` obrigatório antes de `evento`, só com canal de texto ou de anúncios", () => {
    const options = Reflect.getMetadata("necord:options_meta", EventRepublishOptions.prototype) as Record<string, { name: string; required: boolean; channel_types?: ChannelType[] }>;
    expect(Object.values(options).map((o) => [o.name, o.required])).toEqual([["canal", true], ["evento", false]]);
    expect(options.canal!.channel_types).toEqual([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
  });

  it("AC#1: publica no canal informado o evento achado pelo código, sem mencionar ninguém", async () => {
    const { event } = await newEvent("Cópia pelo código");
    expect(await republish(event, ALLIES, ownerDiscordId, event.code.toLowerCase())).toBe(EVENT_COMMAND_REPLIES.republished(event.name, ALLIES));

    const [copy] = discord.in(ALLIES);
    expect(copy).toEqual(discord.in(MAIN)[0]);
    expect(copy!.embeds[0]!.title).toBe(`Cópia pelo código · #${event.code}`);
    expect(copy!.allowedMentions).toEqual({ parse: [] });
    expect(await findEventPublication(handle.db, event.id, ALLIES)).toMatchObject({ messageId: discord.ids(ALLIES)[0], publishedBy: owner });
    // A original continua onde estava.
    expect((await events.get(event.id))!.discordMessageId).toBe(discord.ids(MAIN)[0]);
  });

  it("AC#2: os botões que estão na cópia inscrevem, trocam de role e tiram", async () => {
    const { event, tank, healer } = await published("Botões da cópia");
    const member = await newUser();
    const copy = () => discord.in(ALLIES)[0]!;

    await clicks.onJoin([buttonClick(member.discordId)], params(copy(), "Tank", EVENT_JOIN_BUTTON).slotId!);
    expect(await signups.list(event.id)).toMatchObject([{ userId: member.id, slotId: tank, status: "confirmed" }]);
    expect(field(same(), "Tank")).toContain(`<@${member.discordId}>`);

    await clicks.onJoin([buttonClick(member.discordId)], params(copy(), "Healer", EVENT_JOIN_BUTTON).slotId!);
    expect((await signups.list(event.id)).filter((s) => s.status === "confirmed")).toMatchObject([{ slotId: healer }]);
    expect(field(same(), "Healer")).toContain(`<@${member.discordId}>`);
    expect(field(same(), "Tank")).toBe("Vaga livre");

    const leaving = buttonClick(member.discordId);
    await clicks.onLeave([leaving], params(copy(), "Sair", EVENT_LEAVE_BUTTON).eventId!);
    expect(field(same(), "Healer")).toBe("Vaga livre");
  });

  it("AC#3: entrar, sair, mover e promover da espera atualizam a original e as duas cópias", async () => {
    const { event, tank, healer } = await published("Lista viva");
    const first = await newUser();
    const second = await newUser();

    await signups.join(event.id, first.id, tank);
    expect(field(same(), "Tank")).toContain(`<@${first.discordId}>`);
    await signups.join(event.id, second.id, tank);
    expect(field(same(), "Lista de espera")).toContain(`<@${second.discordId}>`);
    // Sair promove quem esperava.
    await signups.leave(event.id, first.id);
    expect(field(same(), "Tank")).toContain(`<@${second.discordId}>`);
    expect(field(same(), "Lista de espera")).toBeUndefined();
    await signups.move(event.id, second.id, { kind: "role", slotId: healer }, owner);
    expect(field(same(), "Healer")).toContain(`<@${second.discordId}>`);
    await signups.move(event.id, second.id, { kind: "waitlist" }, owner);
    expect(field(same(), "Lista de espera")).toContain(`<@${second.discordId}>`);
  });

  it("AC#4: fechar, iniciar, finalizar e arquivar chegam a todas as publicações", async () => {
    const { event } = await published("Ciclo inteiro");
    for (const [transition, text] of [["close", "fechadas"], ["start", "andamento"], ["finish", "finalizado"], ["archive", "arquivado"]] as const) {
      await move(event.id, transition);
      expect(field(same(), "Situação")?.toLowerCase()).toContain(text);
      expect(buttons(same()).every((b) => b.disabled)).toBe(true);
    }
  });

  it("AC#4: cancelar chega a todas as publicações, sem botão nenhum", async () => {
    const { event } = await published("Cancelado em todo lugar");
    await move(event.id, "cancel");
    expect(field(same(), "Situação")).toContain("cancelado");
    expect(buttons(same())).toEqual([]);
  });

  it("uma cópia que falha não impede as outras, e a linha dela fica", async () => {
    const { event, tank } = await published("Uma cópia sem permissão");
    discord.fail.edit.set(ALLIES, 50013);
    const member = await newUser();
    await signups.join(event.id, member.id, tank);
    expect(field(discord.in(MAIN)[0], "Tank")).toContain(member.discordId);
    expect(field(discord.in(NEWS)[0], "Tank")).toContain(member.discordId);
    expect(field(discord.in(ALLIES)[0], "Tank")).toBe("Vaga livre");
    expect(await listEventPublications(handle.db, event.id)).toHaveLength(2);
  });

  it("original que falha não impede as cópias", async () => {
    const { event, tank } = await published("Original sem permissão");
    discord.fail.edit.set(MAIN, 50013);
    const member = await newUser();
    await signups.join(event.id, member.id, tank);
    expect(field(discord.in(ALLIES)[0], "Tank")).toContain(member.discordId);
    expect(field(discord.in(NEWS)[0], "Tank")).toContain(member.discordId);
  });

  it("cópia apagada no Discord (mensagem ou canal) perde a linha e não é repostada", async () => {
    const { event, tank } = await published("Apagaram a cópia");
    discord.drop(ALLIES);
    discord.remove(NEWS);
    await signups.join(event.id, (await newUser()).id, tank);
    expect(discord.in(ALLIES)).toEqual([]);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
    expect(discord.in(MAIN)).toHaveLength(1);
  });

  it("AC#5: o mesmo canal duas vezes edita a mensagem que já existe", async () => {
    const { event } = await newEvent("Duas vezes");
    await republish(event, ALLIES);
    const ids = discord.ids(ALLIES);
    expect(await republish(event, ALLIES)).toBe(EVENT_COMMAND_REPLIES.republishUpdated(event.name, ALLIES));
    expect(discord.ids(ALLIES)).toEqual(ids);
    expect(await listEventPublications(handle.db, event.id)).toHaveLength(1);
    expect(timeline.ofAction("event.republished")).toHaveLength(1);
  });

  it("AC#5: cópia apagada é postada de novo e a linha passa a apontar para a mensagem nova", async () => {
    const { event } = await newEvent("Postar de novo");
    await republish(event, ALLIES);
    const before = (await findEventPublication(handle.db, event.id, ALLIES))!;
    discord.drop(ALLIES);
    expect(await republish(event, ALLIES)).toBe(EVENT_COMMAND_REPLIES.republished(event.name, ALLIES));
    expect(discord.ids(ALLIES)).toHaveLength(1);
    expect(await listEventPublications(handle.db, event.id)).toMatchObject([{ id: before.id, messageId: discord.ids(ALLIES)[0] }]);
  });

  it("AC#5: falha que não é mensagem apagada não posta uma segunda", async () => {
    const { event } = await newEvent("Edição recusada");
    await republish(event, ALLIES);
    discord.fail.edit.set(ALLIES, 50013);
    expect(await republish(event, ALLIES)).toContain("Ver canal, Enviar mensagens e Inserir links");
    expect(discord.ids(ALLIES)).toHaveLength(1);
  });

  it("AC#5: o canal de eventos não ganha cópia, só atualiza a original", async () => {
    const { event } = await newEvent("No canal principal");
    const ids = discord.ids(MAIN);
    expect(await republish(event, MAIN)).toBe(EVENT_COMMAND_REPLIES.republishMain(event.name, MAIN));
    expect(discord.ids(MAIN)).toEqual(ids);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
    expect(timeline.ofAction("event.republished")).toEqual([]);
  });

  it("canal principal sem original: inscrições fechadas não criam mensagem, e falha é dita", async () => {
    discord.fail.post.set(MAIN, 50013);
    const { event } = await newEvent("Sem original");
    expect(await republish(event, MAIN)).toContain("Ver canal");
    await move(event.id, "close");
    discord.fail.post.clear();
    expect(await republish(event, MAIN)).toBe(EVENT_COMMAND_REPLIES.republishMainUnpublished(event.name, MAIN));
    expect(discord.in(MAIN)).toEqual([]);
  });

  it("dois comandos ao mesmo tempo no mesmo canal deixam uma linha e uma mensagem", async () => {
    const { event } = await newEvent("Corrida de comandos");
    let waiting = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    discord.hooks.beforeSend = async () => {
      if (++waiting === 2) release();
      await both;
    };
    const replies = await Promise.all([republish(event, ALLIES), republish(event, ALLIES)]);
    expect(waiting).toBe(2);
    expect(discord.ids(ALLIES)).toHaveLength(1);
    expect(await listEventPublications(handle.db, event.id)).toMatchObject([{ messageId: discord.ids(ALLIES)[0] }]);
    expect(replies.sort()).toEqual([EVENT_COMMAND_REPLIES.republished(event.name, ALLIES), EVENT_COMMAND_REPLIES.republishUpdated(event.name, ALLIES)].sort());
    expect(timeline.ofAction("event.republished")).toHaveLength(1);
  });

  it("mudança na lista entre montar a mensagem e gravar a linha não se perde", async () => {
    const { event, tank } = await newEvent("Entrou no meio");
    const member = await newUser();
    discord.hooks.beforeSend = async () => {
      delete discord.hooks.beforeSend;
      await signups.join(event.id, member.id, tank);
    };
    await republish(event, ALLIES);
    expect(field(discord.in(ALLIES)[0], "Tank")).toContain(member.discordId);
  });

  it.each([
    ["canal inexistente", UNKNOWN, undefined, "Não achei o canal"],
    ["canal de voz", VOICE, undefined, "Não achei o canal"],
    ["canal de outra guild", FOREIGN, undefined, "Não achei o canal"],
    ["sem acesso ao canal", ALLIES, 50001, "Ver canal, Enviar mensagens e Inserir links"],
    ["sem permissão de escrever", ALLIES, 50013, "Ver canal, Enviar mensagens e Inserir links"],
  ])("AC#6: %s recusa com clareza e não deixa nada", async (_case, channelId, code, text) => {
    const { event } = await newEvent("Recusa de canal");
    if (code) discord.fail.post.set(channelId, code);
    expect(await republish(event, channelId)).toContain(text);
    expect(discord.in(channelId)).toEqual([]);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
    expect(timeline.ofAction("event.republished")).toEqual([]);
  });

  it("AC#6: se gravar a linha falhar, a mensagem postada é apagada", async () => {
    const { event } = await newEvent("Banco recusou");
    // `published_by` inexistente: a FK recusa o insert depois de a mensagem já estar no canal.
    await expect(embeds.republish(event.id, { id: ALLIES }, MISSING)).rejects.toThrow();
    expect(discord.in(ALLIES)).toEqual([]);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
    expect(timeline.ofAction("event.republished")).toEqual([]);
  });

  it("AC#6: código ou evento inexistente", async () => {
    const { event } = await newEvent("Existe");
    const code = event.code === "Y9Y9" ? "Y8Y8" : "Y9Y9";
    expect(await republish(event, ALLIES, ownerDiscordId, `#${code}`)).toBe(EVENT_COMMAND_REPLIES.unknownCode(code, "republicar"));
    expect(await republish(event, ALLIES, ownerDiscordId, "nome que ninguém usou")).toBe(EVENT_COMMAND_REPLIES.noneToRepublish);
    expect(await embeds.republish(MISSING, { id: ALLIES }, owner)).toEqual({ ok: false, reason: "not_found" });
    expect(discord.in(ALLIES)).toEqual([]);
  });

  it.each([
    ["rascunho", "draft", []],
    ["finalizado", "finished", ["open", "start", "finish"]],
    ["cancelado", "cancelled", ["open", "cancel"]],
    ["arquivado", "archived", ["open", "start", "finish", "archive"]],
  ] as const)("evento %s é recusado dizendo o estado", async (_case, status, transitions) => {
    const { event } = await newEvent(`Inelegível ${status}`, false);
    await move(event.id, ...transitions);
    discord.drop(MAIN);
    expect(await republish(event, ALLIES)).toBe(EVENT_COMMAND_REPLIES.notRepublishable(status));
    // O serviço recusa sozinho, para a porta que vier depois do comando.
    expect(await embeds.republish(event.id, { id: ALLIES }, owner)).toEqual({ ok: false, reason: "ineligible", status });
    expect(discord.in(ALLIES)).toEqual([]);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
  });

  it.each([
    ["fechadas", ["close"]],
    ["em andamento", ["start"]],
  ] as const)("evento com inscrições %s pode ser republicado", async (_case, transitions) => {
    const { event } = await newEvent("Elegível");
    await move(event.id, ...transitions);
    expect(await republish(event, ALLIES)).toBe(EVENT_COMMAND_REPLIES.republished(event.name, ALLIES));
  });

  it("AC#7: membro e caller que não é owner não publicam, nem descobrem o estado do evento", async () => {
    const { event } = await newEvent("Alheio");
    const draft = await newEvent("Rascunho alheio", false);
    for (const who of [await newUser(), await newUser(["member", "caller"])]) {
      expect(await republish(event, ALLIES, who.discordId)).toBe(EVENT_COMMAND_REPLIES.unknownCode(event.code, "republicar"));
      expect(await republish(draft.event, ALLIES, who.discordId)).toBe(EVENT_COMMAND_REPLIES.unknownCode(draft.event.code, "republicar"));
    }
    expect(await republish(event, ALLIES, "729999999999999999")).toBe(EVENT_COMMAND_REPLIES.notRegistered);
    expect(discord.in(ALLIES)).toEqual([]);
    expect(await listEventPublications(handle.db, event.id)).toEqual([]);
    expect(timeline.ofAction("event.republished")).toEqual([]);
  });

  it("AC#7: staff publica evento de outra pessoa", async () => {
    const { event } = await newEvent("Staff publica");
    const staff = await newUser(["member", "staff"]);
    expect(await republish(event, ALLIES, staff.discordId)).toBe(EVENT_COMMAND_REPLIES.republished(event.name, ALLIES));
  });

  it("fora da guild configurada o comando nem consulta o evento", async () => {
    const i = interaction(ownerDiscordId, "799999999999999999");
    await command.onRepublish([i], { canal: { id: ALLIES } });
    expect(i.reply).toHaveBeenCalledWith(expect.objectContaining({ content: EVENT_COMMAND_REPLIES.wrongGuild }));
    expect(discord.in(ALLIES)).toEqual([]);
  });

  it("timeline: quem republicou, qual evento, em que canal e o registro (T2, T14)", async () => {
    const { event } = await newEvent("Na timeline");
    timeline.clear();
    await republish(event, ALLIES);
    const publication = (await findEventPublication(handle.db, event.id, ALLIES))!;
    expect(timeline.actions()).toEqual(["event.republished"]);
    expect(timeline.only("event.republished")).toMatchObject({
      summary: `Evento republicado: Na timeline (#${event.code})`,
      actor: { kind: "user", userId: owner },
      target: { id: event.id, name: `Na timeline (#${event.code})` },
      recordId: publication.id,
      details: [{ name: "Canal", value: `aliados (${ALLIES})` }],
    });
  });

  it("timeline fora do ar não quebra a republicação", async () => {
    const { event } = await newEvent("Timeline quebrada");
    const broken = vi.spyOn(timeline, "publish").mockImplementation(() => {
      throw new Error("fila cheia");
    });
    expect(await republish(event, ALLIES)).toBe(EVENT_COMMAND_REPLIES.republished(event.name, ALLIES));
    broken.mockRestore();
  });
});
