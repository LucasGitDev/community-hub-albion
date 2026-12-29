import "reflect-metadata";
import { banUser, createDb, grantRole, runMigrations, schema, unbanUser, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBotActor } from "./bot-actor.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do ator do bot não podem ser pulados");

/**
 * Ator do bot (TASK-112): a única porta que monta a permissão de quem clica ou digita. O banimento é
 * conferido a cada chamada, sem cache, e uma falha do banco nunca pode virar "ok".
 */
describe.skipIf(!baseUrl)("loadBotActor (TASK-112)", () => {
  let handle: DbHandle;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_bot_actor`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("snowflake sem conta devolve unregistered", async () => {
    expect(await loadBotActor(handle.db, { discordId: "820000000000000001" })).toEqual({ status: "unregistered" });
  });

  it("snowflake de conta ativa devolve o id e a permissão dos papéis", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000002", discordUsername: "ativo" });
    await grantRole(handle.db, user.id, "member");
    const actor = await loadBotActor(handle.db, { discordId: "820000000000000002" });
    expect(actor).toMatchObject({ status: "ok", userId: user.id });
    expect(actor.status === "ok" && actor.ability.can("join", "Event")).toBe(true);
    expect(actor.status === "ok" && actor.ability.can("manage", "all")).toBe(false);
  });

  it("banido pelo snowflake devolve banned com o motivo, mesmo com os papéis intactos", async () => {
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000003", discordUsername: "staff" });
    const alvo = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000004", discordUsername: "alvo" });
    await grantRole(handle.db, alvo.id, "member");
    expect((await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "motivo do teste" })).ok).toBe(true);
    expect(await loadBotActor(handle.db, { discordId: "820000000000000004" })).toEqual({ status: "banned", banReason: "motivo do teste" });
  });

  it("banido pelo id interno também vira banned (chamada do serviço de chamado)", async () => {
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000005", discordUsername: "staff2" });
    const alvo = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000006", discordUsername: "alvo2" });
    await grantRole(handle.db, alvo.id, "member");
    expect((await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "outro motivo" })).ok).toBe(true);
    expect(await loadBotActor(handle.db, { userId: alvo.id })).toEqual({ status: "banned", banReason: "outro motivo" });
  });

  it("desbanido volta a ser ok na próxima chamada, sem reiniciar nada", async () => {
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000007", discordUsername: "staff3" });
    const alvo = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000008", discordUsername: "alvo3" });
    await grantRole(handle.db, alvo.id, "member");
    expect((await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "vai sair" })).ok).toBe(true);
    expect((await loadBotActor(handle.db, { discordId: "820000000000000008" })).status).toBe("banned");
    await unbanUser(handle.db, alvo.id);
    expect(await loadBotActor(handle.db, { discordId: "820000000000000008" })).toMatchObject({ status: "ok", userId: alvo.id });
  });

  it("TASK-052.02: quem tem só a marca de staff, sem capacidades gravadas, não pode nada no bot", async () => {
    const pessoa = await upsertUserByDiscordId(handle.db, { discordId: "820000000000000010", discordUsername: "marcada" });
    await grantRole(handle.db, pessoa.id, "member");
    await grantRole(handle.db, pessoa.id, "staff");
    await handle.db.delete(schema.userCapabilities).where(eq(schema.userCapabilities.userId, pessoa.id));
    const actor = await loadBotActor(handle.db, { discordId: "820000000000000010" });
    expect(actor).toMatchObject({ status: "ok" });
    if (actor.status !== "ok") throw new Error("ator devia estar ok");
    expect(actor.ability.can("manage", "Event")).toBe(false);
    expect(actor.ability.can("manage", "Blacklist")).toBe(false);
    expect(actor.ability.can("manage", "Ban")).toBe(false);
    // Com a capacidade gravada, a mesma pessoa passa a poder: o bot lê do banco a cada chamada.
    await handle.db.insert(schema.userCapabilities).values({ userId: pessoa.id, capability: "bans:manage" });
    const depois = await loadBotActor(handle.db, { discordId: "820000000000000010" });
    if (depois.status !== "ok") throw new Error("ator devia estar ok");
    expect(depois.ability.can("ban", "Ban")).toBe(true);
  });

  it("falha do banco propaga: quem chamou recusa, nunca libera", async () => {
    const broken = { select: () => ({ from: () => ({ where: () => Promise.reject(new Error("db down")) }) }) } as never;
    await expect(loadBotActor(broken, { discordId: "820000000000000009" })).rejects.toThrow("db down");
  });
});
