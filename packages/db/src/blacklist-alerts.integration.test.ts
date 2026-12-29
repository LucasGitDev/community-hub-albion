import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLACKLIST_ALERT_WINDOW_MS, createDb, findAlertPersonByDiscordId, findAlertPersonByUserId, releaseBlacklistAlert, reserveBlacklistAlert, runMigrations, upsertUserByDiscordId, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de aviso da blacklist não podem ser pulados");

/**
 * Reserva de aviso da blacklist (TASK-114.04, BL5) no Postgres real. A janela de 24 h e a concorrência moram no
 * banco, então o teste precisa do banco: um mock não provaria o `ON CONFLICT ... WHERE`.
 */
describe.skipIf(!baseUrl)("reserva de aviso da blacklist (TASK-114.04, Postgres real)", () => {
  let handle: DbHandle;
  let url = "";
  const t0 = new Date("2026-12-01T12:00:00.000Z");
  const later = (ms: number) => new Date(t0.getTime() + ms);
  const DAY = BLACKLIST_ALERT_WINDOW_MS;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_alerts`;
    target.pathname = `/${name}`;
    url = target.toString();
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(url);
    handle = createDb(url);
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("a primeira reserva passa; a segunda, da mesma pessoa e tipo, dentro de 24 h, não passa", async () => {
    const first = await reserveBlacklistAlert(handle.db, { discordId: "1001", kind: "join", now: t0 });
    expect(first?.getTime()).toBe(t0.getTime());
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1001", kind: "join", now: later(60_000) })).toBeNull();
  });

  it("tipo diferente da mesma pessoa não conta na janela", async () => {
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1001", kind: "nick", now: t0 })).not.toBeNull();
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1001", kind: "signup", now: t0 })).not.toBeNull();
  });

  it("passadas 24 h, a reserva volta a passar", async () => {
    await reserveBlacklistAlert(handle.db, { discordId: "1002", kind: "join", now: t0 });
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1002", kind: "join", now: later(DAY - 1) })).toBeNull();
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1002", kind: "join", now: later(DAY + 1) })).not.toBeNull();
  });

  it("duas reservas ao mesmo tempo geram uma só", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => reserveBlacklistAlert(handle.db, { discordId: "1003", kind: "signup", now: t0 })));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it("liberar a reserva deixa a próxima passar, e não derruba uma reserva mais nova", async () => {
    const reserved = (await reserveBlacklistAlert(handle.db, { discordId: "1004", kind: "join", now: t0 }))!;
    await releaseBlacklistAlert(handle.db, { discordId: "1004", kind: "join", reservedAt: reserved });
    const again = await reserveBlacklistAlert(handle.db, { discordId: "1004", kind: "join", now: later(1000) });
    expect(again).not.toBeNull();
    // Liberação com o instante antigo não apaga a reserva nova.
    await releaseBlacklistAlert(handle.db, { discordId: "1004", kind: "join", reservedAt: reserved });
    expect(await reserveBlacklistAlert(handle.db, { discordId: "1004", kind: "join", now: later(2000) })).toBeNull();
  });

  it("a reserva sobrevive a um serviço novo no mesmo banco (reinício)", async () => {
    await reserveBlacklistAlert(handle.db, { discordId: "1005", kind: "nick", now: t0 });
    const restarted = createDb(url, { max: 1 });
    try {
      expect(await reserveBlacklistAlert(restarted.db, { discordId: "1005", kind: "nick", now: later(5 * 60_000) })).toBeNull();
    } finally {
      await restarted.close();
    }
  });

  it("acha a conta pelo id interno e pelo snowflake, com nick e player id", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "1006", discordUsername: "pessoa.teste" });
    await handle.db.execute(sql`update users set game_nick = 'Nick Teste', albion_player_id = 'pid-1' where id = ${user.id}`);
    const byId = await findAlertPersonByUserId(handle.db, user.id);
    const byDiscord = await findAlertPersonByDiscordId(handle.db, "1006");
    expect(byId).toMatchObject({ userId: user.id, discordId: "1006", discordUsername: "pessoa.teste", gameNick: "Nick Teste", albionPlayerId: "pid-1" });
    expect(byDiscord).toEqual(byId);
    expect(await findAlertPersonByDiscordId(handle.db, "999999")).toBeNull();
  });
});
