import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { banUser, createDb, decideNickRequest, grantRole, importDiscordMember, listRoles, requestNick, runMigrations, schema, upsertUserByDiscordId, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de banido sem Membro não podem ser pulados");

/**
 * Banido não ganha o cargo Membro por nenhum caminho do banco (TASK-113, item 7, Postgres real): aprovação de nick
 * e importação. Recusa de pedido continua permitida, porque recusar não dá acesso a ninguém.
 */
describe.skipIf(!baseUrl)("banido não recebe o cargo Membro (TASK-113)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9500000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_ban_membro`;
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

  async function user(roles: ("admin" | "staff")[] = []) {
    const discordId = nextDiscordId();
    const created = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `m${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, created.id, role);
    return { ...created, discordId };
  }

  it("aprovação de nick de quem está banido é recusada, o pedido segue pendente e o nick não muda", async () => {
    const staff = await user(["staff"]);
    const alvo = await user();
    const { request } = await requestNick(handle.db, alvo.id, "NickBanido");
    const ban = await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "motivo do teste" });
    expect(ban.ok).toBe(true);

    const approved = await decideNickRequest(handle.db, { requestId: request.id, decision: "approved", deciderUserId: staff.id, note: null });
    expect(approved).toEqual({ ok: false, reason: "banned" });
    const [row] = await handle.db.select({ status: schema.nickRequests.status }).from(schema.nickRequests).where(eq(schema.nickRequests.id, request.id));
    expect(row!.status).toBe("pending");
    const [account] = await handle.db.select({ gameNick: schema.users.gameNick }).from(schema.users).where(eq(schema.users.id, alvo.id));
    expect(account!.gameNick).toBeNull();
  });

  it("recusar o pedido de quem está banido continua permitido", async () => {
    const staff = await user(["staff"]);
    const alvo = await user();
    const { request } = await requestNick(handle.db, alvo.id, "OutroBanido");
    await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "motivo do teste" });
    const rejected = await decideNickRequest(handle.db, { requestId: request.id, decision: "rejected", deciderUserId: staff.id, note: "não serve" });
    expect(rejected).toMatchObject({ ok: true, request: { status: "rejected" } });
  });

  it("conta ativa continua sendo aprovada normalmente", async () => {
    const staff = await user(["staff"]);
    const alvo = await user();
    const { request } = await requestNick(handle.db, alvo.id, "NickAtivo");
    expect(await decideNickRequest(handle.db, { requestId: request.id, decision: "approved", deciderUserId: staff.id, note: null })).toMatchObject({ ok: true });
  });

  it("importação de membro banido não concede o papel member; a conta segue igual", async () => {
    const staff = await user(["staff"]);
    const alvo = await user();
    await banUser(handle.db, { userId: alvo.id, actorId: staff.id, reason: "motivo do teste" });
    const result = await importDiscordMember(handle.db, { profile: { discordId: alvo.discordId, discordUsername: "x" }, guildTag: null, nick: "ImportBanido" });
    expect(result).toMatchObject({ created: false, roleGranted: false });
    expect(await listRoles(handle.db, alvo.id)).not.toContain("member");
  });
});
