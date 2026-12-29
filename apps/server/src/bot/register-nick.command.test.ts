import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { createDb, createSession, findUserIdByDiscordId, grantRole, listRoles, runMigrations, schema, setGameNick, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { eq, sql } from "drizzle-orm";
import { SlashCommand } from "necord";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { ALBION_PLAYER_LOOKUP } from "../members/albion-lookup.token.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { NickRequestService, type NickRequestedEvent } from "../members/nick-request.service.js";
import { RegisterNickCommand, type SlashInteractionLike } from "./register-nick.command.js";
import type { ReferrerPick } from "./referral.command.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do /registrar não podem ser pulados");

const GUILD = "123456789012345678";
const BOOTSTRAP_ADMIN = "700000000000000099";
/** Membro aprovado que indica nos testes (TASK-123): é o @ escolhido por padrão no comando. */
const REFERRER_DISCORD_ID = "700000000000000500";
const REFERRER_PICK: ReferrerPick = { id: REFERRER_DISCORD_ID, username: "indicador", globalName: "Indicador" };
const PUBLIC_URL = "http://localhost:3000";
const albionCalls: string[] = [];
/** Responde na hora: a espera de até 3 s pela API travada é provada em nick.http.test.ts, e somada aqui estourava o limite do teste. */
const fakeAlbion = { lookup: (nick: string) => (albionCalls.push(nick), Promise.resolve({ status: "unavailable" as const, region: "americas" as const, checkedAt: new Date().toISOString() })) };

function fakeInteraction(discordId: string, guildId: string | null = GUILD) {
  const replies: string[] = [];
  const interaction = {
    guildId,
    user: { id: discordId, username: `user${discordId.slice(-3)}`, globalName: `Global ${discordId.slice(-3)}`, avatar: "abc" },
    reply: vi.fn(async (o: { content: string; flags: MessageFlags.Ephemeral }) => void replies.push(o.content)),
    deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
    editReply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
  } satisfies SlashInteractionLike;
  return { interaction, replies };
}

describe("/registrar metadados Necord (TASK-035)", () => {
  it("registra slash command registrar com opção string nick obrigatória 3–16 (AC#1)", () => {
    const handler = RegisterNickCommand.prototype.onRegister;
    expect(JSON.parse(JSON.stringify(new Reflector().get(SlashCommand, handler)))).toMatchObject({ name: "registrar", description: expect.stringContaining("nick") });
    expect(Reflect.getMetadata("necord:options_meta", handler)).toEqual({
      nick: expect.objectContaining({ name: "nick", required: true, min_length: 3, max_length: 16, resolver: "getString" }),
      // Quem indicou entra aqui como **opcional** (TASK-074, AC#2): o `required: false` é o que
      // garante que registrar sem informar indicação continua sendo o mesmo comando de antes.
      indicado_por: expect.objectContaining({ name: "indicado_por", required: false, resolver: "getUser" }),
    });
  });
});

describe.skipIf(!baseUrl)("/registrar nick pelo Discord (TASK-035, Postgres real + interação falsa)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let command: RegisterNickCommand;
  const events: NickRequestedEvent[] = [];

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_register_nick`;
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
      BOOTSTRAP_ADMIN_DISCORD_IDS: BOOTSTRAP_ADMIN,
      PUBLIC_URL,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] })
      .overrideProvider(ALBION_PLAYER_LOOKUP)
      .useValue(fakeAlbion)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    // Hook do embed da staff (TASK-015) assina o mesmo serviço: aqui um listener registra o disparo.
    app.get(NickRequestService).onRequested((e) => void events.push(e));
    const referrer = await upsertUserByDiscordId(handle.db, { discordId: REFERRER_DISCORD_ID, discordUsername: "indicador" });
    await grantRole(handle.db, referrer.id, "member");
    await setGameNick(handle.db, referrer.id, "Indicador");
    command = new RegisterNickCommand(app.get(NickRegistrationService), handle, GUILD);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    events.length = 0;
  });

  /** Registra pelo comando. Sem o último argumento, o indicador é o membro de teste; `null` simula quem não preenche. */
  const run = async (discordId: string, nick: string, guildId: string | null = GUILD, referrer: ReferrerPick | null = REFERRER_PICK) => {
    const fake = fakeInteraction(discordId, guildId);
    await command.onRegister([fake.interaction], { nick, indicado_por: referrer ?? undefined });
    return fake;
  };
  const referredByOf = async (discordId: string) => {
    const userId = await findUserIdByDiscordId(handle.db, discordId);
    return (await handle.db.select().from(schema.users).where(eq(schema.users.id, userId!)))[0]!.referredBy;
  };
  const requestsOf = async (userId: string) =>
    (await handle.db.select().from(schema.nickRequests).where(eq(schema.nickRequests.userId, userId))).map((r) => [r.nick, r.status]);

  it("usuário novo: criado da conta Discord com papel member, pedido pending, hook do embed e consulta Albion disparados (AC#1, AC#2)", async () => {
    const { interaction, replies } = await run("700000000000000001", "  Ravenmoor ");
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(replies).toEqual([expect.stringContaining("**Ravenmoor** enviado para aprovação")]);
    const userId = await findUserIdByDiscordId(handle.db, "700000000000000001");
    expect(userId).not.toBeNull();
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.id, userId!));
    expect(user).toMatchObject({ discordUsername: "user001", displayName: "Global 001", avatar: "abc", gameNick: null });
    expect(await listRoles(handle.db, userId!)).toEqual(["member"]);
    expect(await requestsOf(userId!)).toEqual([["Ravenmoor", "pending"]]);
    expect(events.map((e) => [e.created, e.request.nick, e.request.userId])).toEqual([[true, "Ravenmoor", userId]]);
    expect(albionCalls).toContain("Ravenmoor");
    // A indicação entra antes do pedido (TASK-123): a conta nova já sai com quem indicou.
    expect(await referredByOf("700000000000000001")).toBe(await findUserIdByDiscordId(handle.db, REFERRER_DISCORD_ID));
  });

  it("quem precisa de indicação e não preenche: recusa com a frase de repetir o comando, sem conta, pedido nem indicação (TASK-123, AC#1 e AC#3)", async () => {
    const { interaction, replies } = await run("700000000000000010", "SemIndicador", GUILD, null);
    expect(interaction.deferReply).toHaveBeenCalled();
    expect(replies).toEqual([expect.stringContaining("Falta dizer quem te indicou. Repita o /registrar e escolha quem te indicou na opção indicado_por.")]);
    expect(replies[0]).toContain("Nada foi registrado.");
    expect(await findUserIdByDiscordId(handle.db, "700000000000000010")).toBeNull();
    expect(events).toEqual([]);
  });

  it("indicador que não é membro ativo: a mesma frase para quem nunca entrou, banido e que saiu, sem nada gravado (TASK-123, AC#2 e AC#3)", async () => {
    const banido = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000011", discordUsername: "banido" });
    await setGameNick(handle.db, banido.id, "Banidao");
    await handle.db.update(schema.users).set({ bannedAt: new Date(), banReason: "teste" }).where(eq(schema.users.id, banido.id));
    const saiu = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000012", discordUsername: "saiu" });
    await setGameNick(handle.db, saiu.id, "SaiuDaGuilda");
    await handle.db.update(schema.users).set({ leftGuildAt: new Date() }).where(eq(schema.users.id, saiu.id));
    const fora = { id: "700000000000000013", username: "fora", globalName: "Fulano" };
    const replies = await Promise.all([banido, saiu].map(async (u) => (await run("700000000000000014", "NovoRuim", GUILD, { id: u.discordId, username: u.discordUsername, globalName: null })).replies[0]));
    replies.push((await run("700000000000000014", "NovoRuim", GUILD, fora)).replies[0]);
    expect(replies).toEqual([
      expect.stringContaining("Não achei **banido** como membro ativo. Confira com quem te chamou."),
      expect.stringContaining("Não achei **saiu** como membro ativo. Confira com quem te chamou."),
      expect.stringContaining("Não achei **Fulano** como membro ativo. Confira com quem te chamou."),
    ]);
    expect(replies.every((r) => r!.includes("Nada foi registrado."))).toBe(true);
    expect(await findUserIdByDiscordId(handle.db, "700000000000000014")).toBeNull();
    expect(events).toEqual([]);
  });

  it("dois envios ao mesmo tempo para quem ainda não tem conta: uma indicação só e um pedido só (TASK-123)", async () => {
    const other = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000520", discordUsername: "outro" });
    await grantRole(handle.db, other.id, "member");
    await setGameNick(handle.db, other.id, "OutroMembro");
    const pick = (id: string): ReferrerPick => ({ id, username: `u${id.slice(-3)}`, globalName: null });
    await Promise.all([run("700000000000000015", "Corrida", GUILD, pick(REFERRER_DISCORD_ID)), run("700000000000000015", "Corrida", GUILD, pick("700000000000000520"))]);
    const userId = (await findUserIdByDiscordId(handle.db, "700000000000000015"))!;
    expect(await requestsOf(userId)).toEqual([["Corrida", "pending"]]);
    const referredBy = await referredByOf("700000000000000015");
    expect([await findUserIdByDiscordId(handle.db, REFERRER_DISCORD_ID), await findUserIdByDiscordId(handle.db, "700000000000000520")]).toContain(referredBy);
  });

  it("quem indica a si mesmo é recusado com a mensagem de autoindicação, sem gravar nada (TASK-123, AC#2)", async () => {
    const eu = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000016", discordUsername: "eu" });
    await grantRole(handle.db, eu.id, "member");
    const { replies } = await run("700000000000000016", "EuMesmo", GUILD, { id: "700000000000000016", username: "eu", globalName: null });
    expect(replies).toEqual([expect.stringContaining("Você não pode indicar a si mesmo")]);
    expect(await referredByOf("700000000000000016")).toBeNull();
    expect(await requestsOf(eu.id)).toEqual([]);
  });

  it("segundo comando corrige a pendência sem duplicar, e quem já declarou não é perguntado de novo (AC#3, AC#4, AC#5)", async () => {
    await run("700000000000000002", "Thalya");
    const referredBefore = await referredByOf("700000000000000002");
    const { replies } = await run("700000000000000002", "ThalyaReal", GUILD, null);
    expect(await referredByOf("700000000000000002")).toBe(referredBefore);
    expect(replies[0]).toContain("pedido pendente foi corrigido para **ThalyaReal**");
    const userId = (await findUserIdByDiscordId(handle.db, "700000000000000002"))!;
    expect(await requestsOf(userId)).toEqual([["ThalyaReal", "pending"]]);
    expect(events.map((e) => e.created)).toEqual([true, false]);
  });

  it("troca: nick vigente e papéis mantidos até aprovar; mesmo nick responde já é o seu (AC#3, AC#4, Q31)", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000003", discordUsername: "old" });
    await grantRole(handle.db, user.id, "staff");
    await setGameNick(handle.db, user.id, "Grimwald");
    const same = await run("700000000000000003", "grimwald");
    expect(same.replies).toEqual(["**Grimwald** já é o seu nick atual. Nada foi enviado."]);
    expect(await requestsOf(user.id)).toEqual([]);
    expect(events).toEqual([]);
    // Membro aprovado troca de nick sem ser perguntado de novo sobre a indicação (TASK-123, AC#5).
    const change = await run("700000000000000003", "GrimwaldII", GUILD, null);
    expect(change.replies[0]).toContain("continua como **Grimwald**, com o mesmo acesso");
    const [row] = await handle.db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(row!.gameNick).toBe("Grimwald");
    expect(await listRoles(handle.db, user.id)).toEqual(["member", "staff"]);
  });

  it("nick inválido: mostra a regra e não cria usuário nem pedido (AC#3, AC#4)", async () => {
    const { replies } = await run("700000000000000004", "Kes trel!");
    expect(replies[0]).toContain("só letras e números");
    expect(await findUserIdByDiscordId(handle.db, "700000000000000004")).toBeNull();
    expect(events).toEqual([]);
  });

  it("fora da guild configurada (outro servidor ou DM): recusa efêmera sem tocar o banco (AC#5)", async () => {
    for (const guildId of ["999999999999999999", null]) {
      const { interaction, replies } = await run("700000000000000005", "OutraGuild", guildId);
      expect(interaction.reply).toHaveBeenCalledWith({ content: "Esse comando só funciona no servidor da guilda.", flags: MessageFlags.Ephemeral });
      expect(interaction.deferReply).not.toHaveBeenCalled();
      expect(replies).toHaveLength(1);
    }
    expect(await findUserIdByDiscordId(handle.db, "700000000000000005")).toBeNull();
  });

  it("id do BOOTSTRAP_ADMIN_DISCORD_IDS recebe admin como no login; ninguém mais ganha papel acima de member", async () => {
    // Admin de BOOTSTRAP_ADMIN_DISCORD_IDS não precisa de indicação, então passa sem indicador (TASK-123).
    const chefe = await run(BOOTSTRAP_ADMIN, "ChefeDaGuilda", GUILD, null);
    expect(chefe.replies[0]).toContain("enviado para aprovação");
    expect(await listRoles(handle.db, (await findUserIdByDiscordId(handle.db, BOOTSTRAP_ADMIN))!)).toEqual(["member", "admin"]);
  });

  it("erro inesperado: loga e responde efêmero sem vazar detalhe; falha ao responder não lança", async () => {
    const broken = new RegisterNickCommand({ registerFromDiscord: () => Promise.reject(new Error("db down")) } as never, handle, GUILD);
    const log = vi.spyOn((broken as unknown as { logger: { error: (m: string) => void } }).logger, "error").mockImplementation(() => {});
    const fake = fakeInteraction("700000000000000006");
    await broken.onRegister([fake.interaction], { nick: "Qualquer" });
    expect(fake.replies).toEqual(["Não consegui registrar seu nick agora. Tente de novo em instantes ou use o painel."]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("db down"));

    const deferFails = fakeInteraction("700000000000000007");
    deferFails.interaction.deferReply.mockRejectedValue(new Error("Unknown interaction"));
    deferFails.interaction.reply.mockRejectedValue(new Error("Unknown interaction"));
    await expect(broken.onRegister([deferFails.interaction], { nick: "Qualquer" })).resolves.toBeUndefined();
    expect(deferFails.interaction.reply).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Não consegui responder"));
  });

  it("painel e comando produzem o mesmo resultado no banco (doc-002)", async () => {
    const panelUser = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000008", discordUsername: "painel" });
    await grantRole(handle.db, panelUser.id, "member");
    await setGameNick(handle.db, panelUser.id, "Antigo");
    const { token } = await createSession(handle.db, panelUser.id, new Date(Date.now() + 3_600_000));
    const post = (nick: string) => request(app.getHttpServer()).post("/api/me/nick").set("Origin", PUBLIC_URL).set("Cookie", `ah_session=${token}`).send({ nick });

    const botUser = await upsertUserByDiscordId(handle.db, { discordId: "700000000000000009", discordUsername: "bot" });
    await grantRole(handle.db, botUser.id, "member");
    await setGameNick(handle.db, botUser.id, "Antigo");

    expect((await post("Primeiro")).status).toBe(201);
    expect((await post("Segundo")).status).toBe(200);
    expect((await post("antigo")).status).toBe(409);
    expect((await post("in valido")).status).toBe(400);
    for (const nick of ["Primeiro", "Segundo", "antigo", "in valido"]) await run("700000000000000009", nick);

    const shape = async (userId: string) => ({
      requests: await requestsOf(userId),
      roles: await listRoles(handle.db, userId),
      gameNick: (await handle.db.select().from(schema.users).where(eq(schema.users.id, userId)))[0]!.gameNick,
    });
    expect(await shape(botUser.id)).toEqual(await shape(panelUser.id));
    expect(await shape(botUser.id)).toEqual({ requests: [["Segundo", "pending"]], roles: ["member"], gameNick: "Antigo" });
  });
});
