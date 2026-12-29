import "reflect-metadata";
import { Test, type TestingModule } from "@nestjs/testing";
import { SchedulerRegistry } from "@nestjs/schedule";
import { createDb, grantRole, listActiveEntriesForMural, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import type { DiscordGuildGateway } from "./discord-guild.gateway.js";
import { MemberBanService } from "../members/member-ban.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { BlacklistMuralService, BLACKLIST_MURAL_ROUTINE, DEFAULT_BLACKLIST_MURAL_INTERVAL_MS } from "./blacklist-mural.service.js";
import { FakeBlacklistMuralGateway, discordError, type FakeMuralMessage } from "./fake-blacklist-mural.gateway.js";
import type { MuralChannelGateway } from "./blacklist-mural.gateway.js";
import { escapeMural, readMuralMark } from "../domain/blacklist-mural.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do mural da blacklist não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const CANAL = "834567890123456789";
const NOTA_SECRETA = "NOTA-INTERNA-MURAL-SECRETA";

/**
 * Mural da blacklist com Postgres real (TASK-114.03, AC 2 e 3): a blacklist de verdade (criar, editar, tirar, banir,
 * desbanir) dispara a reconciliação, e o canal falso recebe só o que deve. O mural é montado à mão sobre o
 * `BlacklistService` do AppModule, com relógio e intervalo injetados. Cada teste usa nomes próprios: o banco é o mesmo
 * dentro do arquivo.
 */
describe.skipIf(!baseUrl)("mural da blacklist com Postgres (TASK-114.03)", () => {
  let handle: DbHandle;
  let moduleRef: TestingModule;
  let blacklist: BlacklistService;
  let bans: MemberBanService;
  let seq = 0;
  const discordId = () => `9400000000000000${String(++seq).padStart(2, "0")}`;
  const clock = () => new Date("2026-12-28T12:00:00.000Z");

  /** Mural novo sobre o canal falso, como o boot faria. */
  function mural(gateway: MuralChannelGateway, options: { channelId?: string | null; intervalMs?: number; registry?: SchedulerRegistry } = {}) {
    const channelId = options.channelId === undefined ? CANAL : options.channelId;
    return new BlacklistMuralService(handle, blacklist, gateway, () => channelId, clock, options.intervalMs ?? DEFAULT_BLACKLIST_MURAL_INTERVAL_MS, options.registry ?? new SchedulerRegistry());
  }

  const actorOf = async (roles: ("staff" | "admin")[] = ["admin"]) => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: discordId(), discordUsername: `mural${seq}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    return user;
  };

  /** Mensagens do mural cujo título é `name` (a entrada aparece com o nome que a staff digitou). */
  const titled = (gateway: FakeBlacklistMuralGateway, name: string): FakeMuralMessage[] => gateway.ownMessages().filter((m) => m.post?.content.title === escapeMural(name));

  /** Espera uma condição (o banco responde em outro tick, então o canal só é lido depois). */
  async function until(condicao: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !condicao(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_mural`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString(), { max: 10 });

    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: target.toString(),
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      PUBLIC_URL,
      DISCORD_BOT_ENABLED: "false",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    // Discord falso só para o banimento: a pessoa não está na guild, então a remoção de cargos termina na hora.
    const discordGuild: DiscordGuildGateway = {
      setNickname: async () => {},
      addRole: async () => {},
      removeRole: async () => {},
      readMemberRoles: async () => {
        throw discordError(10007, "Unknown Member");
      },
    };
    moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(parsed.env, { bot: false, timeline: new FakeTimelinePublisher(), discordGuild })],
    }).compile();
    blacklist = moduleRef.get(BlacklistService, { strict: false });
    bans = moduleRef.get(MemberBanService, { strict: false });
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
    await handle?.close();
  });

  it("criar, editar, tirar, banir e desbanir refletem no canal, e o nota interna nunca vai ao canal", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    const m = mural(gateway);
    m.onModuleInit();
    m.botReady();
    await m.settled();

    const criada = await blacklist.create(admin.id, {
      displayName: "Mural Criada",
      publicText: "texto do mural",
      internalNote: NOTA_SECRETA,
      identifiers: [{ kind: "game_nick", value: "NickMuralCriada" }],
    });
    if (!criada.ok) throw new Error("setup");
    await m.settled();
    expect(titled(gateway, "Mural Criada")).toHaveLength(1);
    expect(JSON.stringify(gateway.ownMessages())).not.toContain(NOTA_SECRETA);

    await blacklist.edit(admin.id, criada.entry.id, { publicText: "texto novo" }, true);
    await m.settled();
    expect(titled(gateway, "Mural Criada")[0]?.post?.content.description).toBe("texto novo");
    expect(titled(gateway, "Mural Criada")).toHaveLength(1);

    await blacklist.remove(admin.id, criada.entry.id, true);
    await m.settled();
    expect(titled(gateway, "Mural Criada")).toHaveLength(0);

    // Banir cria uma entrada que aparece no mural; desbanir tira e a mensagem sai.
    const alvo = await upsertUserByDiscordId(handle.db, { discordId: discordId(), discordUsername: "mural-banido" });
    const banned = await bans.ban(alvo.id, admin.id, "motivo interno do banimento", "texto do banimento");
    expect(banned).toMatchObject({ ok: true });
    await m.settled();
    const entradaDoBan = (await blacklist.list({ status: "active", limit: 100 }, true)).entries.find((e) => e.linkedUser?.id === alvo.id);
    expect(entradaDoBan).toBeDefined();
    // Sem nick do jogo, a entrada leva o @ do Discord como nome: no canal entra a frase neutra.
    expect(entradaDoBan!.displayName).toBe("@mural-banido");
    const doBan = () => gateway.ownMessages().filter((message) => message.post?.content.description === "texto do banimento");
    expect(doBan().map((message) => message.post?.content.title)).toEqual(["Pessoa sem nick do jogo"]);
    expect(JSON.stringify(gateway.ownMessages())).not.toContain("mural-banido");
    expect(JSON.stringify(gateway.ownMessages())).not.toContain("motivo interno do banimento");

    await bans.unban(alvo.id, admin.id);
    await m.settled();
    expect(doBan()).toHaveLength(0);
  });

  it("reiniciar o servidor (serviço novo, mesmo canal) não duplica o que já está publicado", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    await blacklist.create(admin.id, { displayName: "Mural Reinicio", publicText: null, internalNote: null, identifiers: [{ kind: "common_nick", value: "ApelidoReinicio" }] });
    const primeira = mural(gateway);
    primeira.botReady();
    await primeira.settled();
    const antes = gateway.writes.length;
    const mensagens = gateway.ownMessages().length;

    const depois = mural(gateway);
    depois.botReady();
    await depois.settled();
    expect(gateway.writes.length).toBe(antes);
    expect(gateway.ownMessages()).toHaveLength(mensagens);
    expect(titled(gateway, "Mural Reinicio")).toHaveLength(1);
  });

  it("passada repetida sem mudança não faz nenhuma escrita", async () => {
    const gateway = new FakeBlacklistMuralGateway();
    const m = mural(gateway);
    m.botReady();
    await m.settled();
    gateway.writes.length = 0;
    void m.request();
    await m.settled();
    expect(gateway.writes).toEqual([]);
  });

  it("Discord fora e volta: a diferença é corrigida depois, sem duplicar", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    const m = mural(gateway);
    m.onModuleInit();
    m.botReady();
    await m.settled();

    gateway.failAlways("post", discordError(500, "Discord fora"));
    await blacklist.create(admin.id, { displayName: "Mural Queda", publicText: null, internalNote: null, identifiers: [{ kind: "game_nick", value: "NickQueda" }] });
    await m.settled();
    expect(m.status()).toMatchObject({ state: "error" });
    expect(titled(gateway, "Mural Queda")).toHaveLength(0);

    // Sem nova passada nada acontece: a próxima é o timer (ou um pedido). Aqui, o pedido.
    gateway.recover();
    void m.request();
    await m.settled();
    expect(titled(gateway, "Mural Queda")).toHaveLength(1);
    expect(m.status()).toMatchObject({ state: "ok" });
  });

  it("mensagem apagada à mão volta na passada seguinte, e reiniciar não duplica", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    await blacklist.create(admin.id, { displayName: "Mural Apagada", publicText: null, internalNote: null, identifiers: [{ kind: "game_nick", value: "NickApagada" }] });
    const m = mural(gateway);
    m.botReady();
    await m.settled();
    gateway.deleteByHand(titled(gateway, "Mural Apagada")[0]!.id);
    expect(titled(gateway, "Mural Apagada")).toHaveLength(0);

    void m.request();
    await m.settled();
    expect(titled(gateway, "Mural Apagada")).toHaveLength(1);
    const reiniciado = mural(gateway);
    reiniciado.botReady();
    await reiniciado.settled();
    expect(titled(gateway, "Mural Apagada")).toHaveLength(1);
  });

  it("uma passada por vez: pedidos no meio de uma passada geram só mais UMA depois dela", async () => {
    const gateway = new FakeBlacklistMuralGateway();
    let liberar: () => void = () => {};
    gateway.hold = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mural(gateway);
    m.botReady();
    await until(() => gateway.calls.readPage === 1);
    expect(gateway.calls.readPage).toBe(1);

    void m.request();
    void m.request();
    void m.request();
    liberar();
    await m.settled();
    expect(gateway.calls.readPage).toBe(2);
  });

  it("o ouvinte volta na hora mesmo com o Discord travado: a operação de banir não espera o canal", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    let liberar: () => void = () => {};
    gateway.hold = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mural(gateway);
    m.onModuleInit();
    m.botReady();
    await until(() => gateway.calls.readPage === 1);

    // Se o ouvinte esperasse a passada, este `await` nunca voltaria e o teste estouraria o tempo limite.
    const criada = await blacklist.create(admin.id, { displayName: "Mural Travada", publicText: null, internalNote: null, identifiers: [{ kind: "game_nick", value: "NickTravada" }] });
    expect(criada).toMatchObject({ ok: true });
    expect(gateway.writes).toEqual([]);

    liberar();
    await m.settled();
    expect(titled(gateway, "Mural Travada")).toHaveLength(1);
  });

  it("situação: off sem canal, pending antes da primeira passada, error com frase e a última vez que deu certo, depois ok", async () => {
    const gateway = new FakeBlacklistMuralGateway();
    expect(mural(gateway, { channelId: null }).status()).toMatchObject({ state: "off" });

    const m = mural(gateway);
    expect(m.status()).toEqual({ state: "pending" });
    m.botReady();
    await m.settled();
    const ativas = (await listActiveEntriesForMural(handle.db)).length;
    expect(m.status()).toEqual({ state: "ok", syncedAt: clock().toISOString(), count: ativas });

    gateway.failAlways("readPage", discordError(50013));
    void m.request();
    await m.settled();
    const erro = m.status();
    expect(erro).toMatchObject({ state: "error", lastOkAt: clock().toISOString() });
    if (erro.state !== "error") throw new Error("esperava erro");
    expect(erro.reason).toContain("permissão");
    expect(erro.reason).not.toContain("50013");

    gateway.recover();
    void m.request();
    await m.settled();
    expect(m.status()).toMatchObject({ state: "ok" });
  });

  it("sem canal: a criação não toca o Discord, e o timer não escreve nada", async () => {
    const admin = await actorOf();
    const gateway = new FakeBlacklistMuralGateway();
    const registry = new SchedulerRegistry();
    const m = mural(gateway, { channelId: null, registry });
    m.onModuleInit();
    m.botReady();
    await blacklist.create(admin.id, { displayName: "Mural Sem Canal", publicText: null, internalNote: null, identifiers: [{ kind: "game_nick", value: "NickSemCanal" }] });
    await m.settled();
    expect(gateway.calls.readPage).toBe(0);
    expect(gateway.writes).toEqual([]);
    // O timer liga com o bot (TASK-122: o canal pode ser escolhido depois, sem reiniciar); sem canal, a passada não escreve.
    expect(registry.doesExist("interval", BLACKLIST_MURAL_ROUTINE)).toBe(true);
  });

  it("timer: ligado no boot com o intervalo injetado e desligado ao encerrar", async () => {
    const registry = new SchedulerRegistry();
    const gateway = new FakeBlacklistMuralGateway();
    const m = mural(gateway, { registry, intervalMs: 60_000 });
    m.botReady();
    await m.settled();
    expect(registry.doesExist("interval", BLACKLIST_MURAL_ROUTINE)).toBe(true);
    m.onModuleDestroy();
    expect(registry.doesExist("interval", BLACKLIST_MURAL_ROUTINE)).toBe(false);
  });

  it("a marca do rodapé aponta para a entrada certa e carrega o hash do conteúdo publicado", async () => {
    const gateway = new FakeBlacklistMuralGateway();
    const m = mural(gateway);
    m.botReady();
    await m.settled();
    const ativas = await listActiveEntriesForMural(handle.db);
    expect(gateway.ownMessages().length).toBeGreaterThan(0);
    for (const message of gateway.ownMessages()) {
      const mark = readMuralMark(message.footer);
      expect(mark).not.toBeNull();
      expect(ativas.find((e) => e.id === mark?.entryId)?.displayName).toBeDefined();
      expect(mark?.hash).toMatch(/^[0-9a-f]{8}$/);
    }
  });

});
