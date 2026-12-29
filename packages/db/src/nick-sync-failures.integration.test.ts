import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  banUser,
  bumpNickSyncFailure,
  clearNickSyncFailure,
  createDb,
  listNickSyncFailures,
  listNickSyncFailuresOfUser,
  markLeftGuildForDev,
  recordNickSyncFailure,
  schema,
  requestNick,
  runMigrations,
  setGameNick,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de falha de nick não podem ser pulados");

/**
 * Falha em aberto de apelido e cargo Membro (TASK-106, Postgres real). O que importa: uma linha por pessoa e ação,
 * falha nova substitui a antiga, tentativa que falha soma, e banido some da lista sem ser apagado.
 */
describe.skipIf(!baseUrl)("falha de sincronização do nick no banco (TASK-106)", () => {
  let handle: DbHandle;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_nick_sync`;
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

  async function pessoaComPedido(nick: string) {
    seq++;
    const user = await upsertUserByDiscordId(handle.db, { discordId: `9400000000000000${String(seq).padStart(2, "0")}`, discordUsername: `sync${seq}` });
    await setGameNick(handle.db, user.id, nick);
    const { request } = await requestNick(handle.db, user.id, `${nick}2`);
    return { user, request };
  }

  it("falha nova cria a linha; de novo com outro motivo substitui e a tentativa volta para 1", async () => {
    const { user, request } = await pessoaComPedido("Ana");
    await recordNickSyncFailure(handle.db, { userId: user.id, action: "nickname", requestId: request.id, reason: "timeout" });
    await bumpNickSyncFailure(handle.db, { userId: user.id, action: "nickname", reason: "other" });
    let rows = await listNickSyncFailuresOfUser(handle.db, user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "nickname", reason: "other", attempts: 2, requestId: request.id });

    await recordNickSyncFailure(handle.db, { userId: user.id, action: "nickname", requestId: request.id, reason: "bot_permission" });
    rows = await listNickSyncFailuresOfUser(handle.db, user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "bot_permission", attempts: 1 });
  });

  it("apelido e cargo são linhas independentes; limpar um não mexe no outro", async () => {
    const { user, request } = await pessoaComPedido("Bia");
    await recordNickSyncFailure(handle.db, { userId: user.id, action: "nickname", requestId: request.id, reason: "guild_owner" });
    await recordNickSyncFailure(handle.db, { userId: user.id, action: "member_role", requestId: request.id, reason: "not_in_guild" });
    await clearNickSyncFailure(handle.db, { userId: user.id, action: "nickname" });
    const rows = await listNickSyncFailuresOfUser(handle.db, user.id);
    expect(rows.map((r) => r.action)).toEqual(["member_role"]);
  });

  it("a lista da staff traz o nick vigente e esconde banido, sem apagar a linha dele", async () => {
    const vivo = await pessoaComPedido("Caio");
    const banido = await pessoaComPedido("Dani");
    await recordNickSyncFailure(handle.db, { userId: vivo.user.id, action: "member_role", requestId: vivo.request.id, reason: "other" });
    await recordNickSyncFailure(handle.db, { userId: banido.user.id, action: "member_role", requestId: banido.request.id, reason: "other" });
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "9499999999999999999", discordUsername: "chefe" });
    await banUser(handle.db, { userId: banido.user.id, actorId: staff.id, reason: "motivo do teste" });

    const rows = await listNickSyncFailures(handle.db);
    const ids = rows.map((r) => r.userId);
    expect(ids).toContain(vivo.user.id);
    expect(ids).not.toContain(banido.user.id);
    expect(rows.find((r) => r.userId === vivo.user.id)).toMatchObject({ gameNick: "Caio", action: "member_role", reason: "other" });
    expect(await listNickSyncFailuresOfUser(handle.db, banido.user.id)).toHaveLength(1);
  });

  it("quem saiu do servidor some da lista e volta quando volta; includeHidden mostra os dois casos (ajuste 2)", async () => {
    const { user, request } = await pessoaComPedido("Eva");
    await recordNickSyncFailure(handle.db, { userId: user.id, action: "member_role", requestId: request.id, reason: "not_in_guild" });
    await markLeftGuildForDev(handle.db, user.id);
    expect((await listNickSyncFailures(handle.db)).map((r) => r.userId)).not.toContain(user.id);
    expect(await listNickSyncFailures(handle.db, { userId: user.id, includeHidden: true })).toHaveLength(1);
    await handle.db.update(schema.users).set({ leftGuildAt: null }).where(eq(schema.users.id, user.id));
    expect((await listNickSyncFailures(handle.db)).map((r) => r.userId)).toContain(user.id);
  });

  it("banido aparece só com includeHidden, e a linha continua no banco (ajuste 2)", async () => {
    const { user, request } = await pessoaComPedido("Fabi");
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "9488888888888888888", discordUsername: "chefe2" });
    await recordNickSyncFailure(handle.db, { userId: user.id, action: "member_role", requestId: request.id, reason: "other" });
    await banUser(handle.db, { userId: user.id, actorId: staff.id, reason: "motivo do teste" });
    expect((await listNickSyncFailures(handle.db)).map((r) => r.userId)).not.toContain(user.id);
    expect(await listNickSyncFailures(handle.db, { userId: user.id, includeHidden: true })).toHaveLength(1);
  });
});
