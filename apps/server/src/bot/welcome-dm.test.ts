import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { banUser, createDb, findUserIdByDiscordId, getNickStatus, grantRole, listRoles, runMigrations, schema, setGameNick, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { parseEnv } from "../config/env.js";
import type { EmbedView } from "../domain/embed-view.js";
import { REGISTER_REPLIES } from "../domain/register-nick.js";
import { WELCOME_NICK_MODAL, WELCOME_REGISTER_BUTTON, WELCOME_REPLIES } from "../domain/welcome-dm.js";
import { ALBION_PLAYER_LOOKUP } from "../members/albion-lookup.token.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { RegisterNickCommand, type SlashInteractionLike } from "./register-nick.command.js";
import type { WelcomeGateway } from "./welcome-dm.gateway.js";
import { WelcomeInteractions } from "./welcome-dm.interactions.js";
import { WelcomeListener } from "./welcome-dm.listener.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes das boas-vindas não podem ser pulados");

const GUILD = "123456789012345678";
const PUBLIC_URL = "http://localhost:3000";
const STAFF = "700000000000000099";
const hangingAlbion = { lookup: () => new Promise<never>(() => undefined) };
const NO_DB = {} as DbHandle; // qualquer toque no banco lança TypeError

/** Perfil para o banco (DiscordProfile). */
const profileOf = (discordId: string) => ({ discordId, discordUsername: `user${discordId.slice(-3)}`, displayName: `Global ${discordId.slice(-3)}`, avatar: "abc" });
/** Usuário da interação do discord.js. */
const userOf = (discordId: string) => ({ id: discordId, username: `user${discordId.slice(-3)}`, globalName: `Global ${discordId.slice(-3)}`, avatar: "abc" });

function fakeGateway(members: string[] = []) {
  const present = new Set(members);
  const sent: { discordId: string; view: EmbedView }[] = [];
  const gateway = {
    sent,
    members: present,
    sendDirect: vi.fn(async (discordId: string, view: EmbedView) => void sent.push({ discordId, view })),
    isGuildMember: vi.fn(async (discordId: string) => present.has(discordId)),
  };
  return gateway;
}

const member = (discordId: string, opts: { guildId?: string; bot?: boolean } = {}) => ({
  user: { id: discordId, bot: opts.bot ?? false },
  guild: { id: opts.guildId ?? GUILD, name: "Ravens" },
});

function buttonInteraction(discordId: string) {
  const showModal = vi.fn(async (_payload: unknown) => undefined);
  const interaction = { user: userOf(discordId), guildId: null, showModal, reply: vi.fn(async () => undefined), deferReply: vi.fn(async () => undefined), editReply: vi.fn(async () => undefined) };
  return { interaction, showModal };
}

/** Membro aprovado que indica nos testes (TASK-123). */
const REFERRER_NICK = "Indicador";
const REFERRER_DISCORD_ID = "800000000000000900";

/** `referrerNick` null simula modal enviado antes do campo existir: o Discord não traz o campo. */
function modalInteraction(discordId: string, nick: string, guildId: string | null = null, referrerNick: string | null = REFERRER_NICK) {
  const replies: string[] = [];
  const interaction = {
    user: userOf(discordId),
    guildId,
    fields: {
      getTextInputValue: (customId: string) => {
        if (customId === WELCOME_NICK_MODAL.field.customId) return nick;
        if (customId === WELCOME_NICK_MODAL.referrerField.customId && referrerNick !== null) return referrerNick;
        throw new Error(`campo ausente: ${customId}`);
      },
    },
    reply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
    deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
    editReply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
  };
  return { interaction, replies };
}

function slashInteraction(discordId: string) {
  const replies: string[] = [];
  const interaction = {
    guildId: GUILD,
    user: { id: discordId, username: `user${discordId.slice(-3)}`, globalName: `Global ${discordId.slice(-3)}`, avatar: "abc" },
    reply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
    deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
    editReply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
  } satisfies SlashInteractionLike;
  return { interaction, replies };
}

describe("boas-vindas sem banco: quem não recebe e o botão que só abre o modal (TASK-120, NJ6, AC#2)", () => {
  it("outra guild e bot não tocam no banco nem mandam privado", async () => {
    const gateway = fakeGateway();
    const listener = new WelcomeListener(NO_DB, gateway, GUILD, PUBLIC_URL);
    await listener.onMemberAdd([member("800000000000000001", { guildId: "999999999999999999" })] as never);
    await listener.onMemberAdd([member("800000000000000002", { bot: true })] as never);
    expect(gateway.sendDirect).not.toHaveBeenCalled();
  });

  it("o botão abre o modal sem consultar banco nem o servidor", async () => {
    const gateway = fakeGateway();
    const interactions = new WelcomeInteractions(NO_DB, {} as NickRegistrationService, gateway);
    const { interaction, showModal } = buttonInteraction("800000000000000003");
    await interactions.onRegisterButton([interaction as never]);
    expect(showModal).toHaveBeenCalledWith(expect.objectContaining({ custom_id: WELCOME_NICK_MODAL.customId }));
    expect(gateway.isGuildMember).not.toHaveBeenCalled();
    expect(WELCOME_REGISTER_BUTTON).toBe("welcome/register-nick");
  });
});

describe.skipIf(!baseUrl)("boas-vindas com Postgres real (TASK-120)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let registration: NickRegistrationService;
  let command: RegisterNickCommand;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_welcome_dm`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: GUILD,
      DATABASE_URL: target.toString(),
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      BOOTSTRAP_ADMIN_DISCORD_IDS: STAFF,
      PUBLIC_URL,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] })
      .overrideProvider(ALBION_PLAYER_LOOKUP)
      .useValue(hangingAlbion)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    registration = app.get(NickRegistrationService);
    command = new RegisterNickCommand(registration, handle, GUILD);
    const referrer = await upsertUserByDiscordId(handle.db, profileOf(REFERRER_DISCORD_ID));
    await grantRole(handle.db, referrer.id, "member");
    await setGameNick(handle.db, referrer.id, REFERRER_NICK);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const build = (gateway: WelcomeGateway) => new WelcomeInteractions(handle, registration, gateway);
  const requestsOf = async (discordId: string) => {
    const userId = await findUserIdByDiscordId(handle.db, discordId);
    if (!userId) return [];
    return (await handle.db.select().from(schema.nickRequests).where(eq(schema.nickRequests.userId, userId))).map((r) => [r.nick, r.status]);
  };
  const rolesOf = async (discordId: string) => {
    const userId = await findUserIdByDiscordId(handle.db, discordId);
    return userId ? (await listRoles(handle.db, userId)).sort() : null;
  };
  const staffId = async () => (await upsertUserByDiscordId(handle.db, profileOf(STAFF))).id;

  describe("ouvinte guildMemberAdd (AC#1, AC#4, AC#5)", () => {
    it("entrou no servidor: recebe o embed no privado e nenhuma conta é criada", async () => {
      const gateway = fakeGateway();
      await new WelcomeListener(handle, gateway, GUILD, PUBLIC_URL).onMemberAdd([member("800000000000000010")] as never);
      expect(gateway.sendDirect).toHaveBeenCalledTimes(1);
      expect(gateway.sent[0]?.discordId).toBe("800000000000000010");
      expect(gateway.sent[0]?.view.title).toBe("Boas-vindas a Ravens");
      expect(await findUserIdByDiscordId(handle.db, "800000000000000010")).toBeNull();
    });

    it("banido não recebe", async () => {
      const gateway = fakeGateway();
      const user = await upsertUserByDiscordId(handle.db, profileOf("800000000000000011"));
      await banUser(handle.db, { userId: user.id, actorId: await staffId(), reason: "motivo de teste 120" });
      await new WelcomeListener(handle, gateway, GUILD, PUBLIC_URL).onMemberAdd([member("800000000000000011")] as never);
      expect(gateway.sendDirect).not.toHaveBeenCalled();
    });

    it("quem já tem nick aprovado não recebe", async () => {
      const gateway = fakeGateway();
      const user = await upsertUserByDiscordId(handle.db, profileOf("800000000000000012"));
      await setGameNick(handle.db, user.id, "Kestrel");
      await new WelcomeListener(handle, gateway, GUILD, PUBLIC_URL).onMemberAdd([member("800000000000000012")] as never);
      expect(gateway.sendDirect).not.toHaveBeenCalled();
    });

    it("quem tem pedido pendente não recebe", async () => {
      const gateway = fakeGateway();
      await registration.registerFromDiscord(profileOf("800000000000000013"), "Ravenmoor", { nick: REFERRER_NICK });
      await new WelcomeListener(handle, gateway, GUILD, PUBLIC_URL).onMemberAdd([member("800000000000000013")] as never);
      expect(gateway.sendDirect).not.toHaveBeenCalled();
    });

    it("privado fechado (50007): uma linha de log, sem exceção e sem mensagem no servidor", async () => {
      const gateway = fakeGateway();
      gateway.sendDirect.mockRejectedValueOnce(Object.assign(new Error("Cannot send messages to this user"), { code: 50007 }));
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      await expect(new WelcomeListener(handle, gateway, GUILD, PUBLIC_URL).onMemberAdd([member("800000000000000014")] as never)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("Boas-vindas no privado não enviadas para 800000000000000014");
    });
  });

  describe("formulário do nick (AC#2, AC#3, AC#5)", () => {
    it("membro presente e nick novo: mesmo pedido e mesma resposta do /registrar", async () => {
      const gateway = fakeGateway(["800000000000000020", "800000000000000021"]);
      const welcome = modalInteraction("800000000000000020", "Ravenmoor");
      await build(gateway).onNickSubmit([welcome.interaction as never]);
      const slash = slashInteraction("800000000000000021");
      await command.onRegister([slash.interaction], { nick: "Ravenmoor", indicado_por: { id: REFERRER_DISCORD_ID, username: "indicador", globalName: null } });
      expect(welcome.replies).toEqual(slash.replies);
      expect(welcome.replies[0]).toContain("**Ravenmoor** enviado para aprovação");
      expect(welcome.interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(await requestsOf("800000000000000020")).toEqual([["Ravenmoor", "pending"]]);
      expect(await requestsOf("800000000000000020")).toEqual(await requestsOf("800000000000000021"));
      expect(await rolesOf("800000000000000020")).toEqual(await rolesOf("800000000000000021"));
    });

    it("sem quem indicou (campo vazio ou modal antigo sem o campo): recusa clara, sem conta, pedido nem indicação (TASK-123, AC#1 e AC#3)", async () => {
      const gateway = fakeGateway(["800000000000000030", "800000000000000031"]);
      const vazio = modalInteraction("800000000000000030", "Ravenmoor", null, "");
      await build(gateway).onNickSubmit([vazio.interaction as never]);
      const antigo = modalInteraction("800000000000000031", "Ravenmoor", null, null);
      await build(gateway).onNickSubmit([antigo.interaction as never]);
      for (const r of [vazio.replies, antigo.replies]) {
        expect(r).toEqual([expect.stringContaining("Preencha o campo Quem te indicou e envie de novo.")]);
        expect(r[0]).toContain("Nada foi registrado.");
      }
      expect(await findUserIdByDiscordId(handle.db, "800000000000000030")).toBeNull();
      expect(await findUserIdByDiscordId(handle.db, "800000000000000031")).toBeNull();
    });

    it("indicador que não é membro ativo no formulário: a mesma frase do comando, sem nada gravado (TASK-123, AC#2)", async () => {
      const gateway = fakeGateway(["800000000000000032"]);
      const { interaction, replies } = modalInteraction("800000000000000032", "Ravenmoor", null, "NinguemAqui");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies).toEqual([expect.stringContaining("Não achei um membro ativo com esse nick. Confira a grafia com quem te chamou.")]);
      expect(await findUserIdByDiscordId(handle.db, "800000000000000032")).toBeNull();
    });

    it("o mesmo formulário dentro do servidor também funciona", async () => {
      const gateway = fakeGateway(["800000000000000022"]);
      const { interaction, replies } = modalInteraction("800000000000000022", "Ravenmoor", GUILD);
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies[0]).toContain("enviado para aprovação");
    });

    it("membro ausente do servidor: recusa com frase clara e não cria conta", async () => {
      const gateway = fakeGateway([]);
      const { interaction, replies } = modalInteraction("800000000000000023", "Ravenmoor");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies).toEqual([WELCOME_REPLIES.notMember]);
      expect(await findUserIdByDiscordId(handle.db, "800000000000000023")).toBeNull();
    });

    it("consulta do servidor falhando: pede para tentar de novo e não cria conta", async () => {
      const gateway = fakeGateway();
      gateway.isGuildMember.mockRejectedValueOnce(new Error("503"));
      const { interaction, replies } = modalInteraction("800000000000000024", "Ravenmoor");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies).toEqual([WELCOME_REPLIES.memberCheckFailed]);
      expect(await findUserIdByDiscordId(handle.db, "800000000000000024")).toBeNull();
    });

    it("banido que ainda está no servidor: recebe a mensagem de banido e não faz pedido", async () => {
      const gateway = fakeGateway(["800000000000000025"]);
      const user = await upsertUserByDiscordId(handle.db, profileOf("800000000000000025"));
      await banUser(handle.db, { userId: user.id, actorId: await staffId(), reason: "motivo de teste 120" });
      const { interaction, replies } = modalInteraction("800000000000000025", "Ravenmoor");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies).toEqual([BOT_BANNED_REPLY]);
      expect(await requestsOf("800000000000000025")).toEqual([]);
    });

    it("nick inválido: explica e aponta o botão para tentar de novo, sem criar conta", async () => {
      const gateway = fakeGateway(["800000000000000026"]);
      const { interaction, replies } = modalInteraction("800000000000000026", "ab");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies[0]).toContain("Nick inválido");
      expect(replies[0]).toContain(WELCOME_REPLIES.retryHint);
      expect(await findUserIdByDiscordId(handle.db, "800000000000000026")).toBeNull();
    });

    it("novo pedido e depois um pedido corrigido: o pendente troca de nick, como no /registrar", async () => {
      const gateway = fakeGateway(["800000000000000027"]);
      const first = modalInteraction("800000000000000027", "Ravenmoor");
      await build(gateway).onNickSubmit([first.interaction as never]);
      const second = modalInteraction("800000000000000027", "Kestrel");
      await build(gateway).onNickSubmit([second.interaction as never]);
      expect(second.replies[0]).toContain("pedido pendente foi corrigido para **Kestrel**");
      expect(await requestsOf("800000000000000027")).toEqual([["Kestrel", "pending"]]);
    });

    it("nick igual ao vigente: diz que já é o atual e não manda nada", async () => {
      const gateway = fakeGateway(["800000000000000028"]);
      const user = await upsertUserByDiscordId(handle.db, profileOf("800000000000000028"));
      await setGameNick(handle.db, user.id, "Kestrel");
      const { interaction, replies } = modalInteraction("800000000000000028", "kestrel");
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies[0]).toContain("já é o seu nick atual");
      expect((await getNickStatus(handle.db, user.id)).pending).toBeNull();
    });

    it("falha inesperada no registro: mesma mensagem de falha do /registrar", async () => {
      const gateway = fakeGateway(["800000000000000029"]);
      vi.spyOn(registration, "registerFromDiscord").mockRejectedValueOnce(new Error("banco fora"));
      const { interaction, replies } = modalInteraction("800000000000000029", "Ravenmoor");
      const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      await build(gateway).onNickSubmit([interaction as never]);
      expect(replies).toEqual([REGISTER_REPLIES.failed]);
      expect(error).toHaveBeenCalled();
    });
  });
});
