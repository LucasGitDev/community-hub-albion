import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { banUser, createDb, grantRole, revokeRoleGuarded, runMigrations, upsertUserByDiscordId, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de papel de admin não podem ser pulados");

/**
 * Último admin ativo (TASK-114.01, revisão de segurança) no Postgres real. Banir e tirar papel de admin se
 * enxergam pela mesma ordem de travas: nunca sobra zero admin ativo, e nenhuma rodada volta com 40P01.
 */
describe.skipIf(!baseUrl)("papel de admin e último admin ativo (Postgres real)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9400000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_roles`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString(), { max: 10 });
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  /** Deixa de pé só os admins que o teste criar: os de rodadas anteriores saem do ar (banidos). */
  async function freshAdmins(n: number): Promise<string[]> {
    await handle.db.execute(sql`update users set banned_at = now(), ban_reason = 'reset' where banned_at is null and id in (select user_id from user_roles where role = 'admin')`);
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const discordId = nextDiscordId();
      const u = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `adm${discordId.slice(-4)}` });
      await grantRole(handle.db, u.id, "admin");
      out.push(u.id);
    }
    return out;
  }

  const activeAdmins = async () =>
    Number((await handle.db.execute(sql`select count(*)::int as n from user_roles r join users u on u.id = r.user_id where r.role = 'admin' and u.banned_at is null`))[0]!.n);

  const failures = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason);

  it("admin banido não conta: com um ativo e um banido, tirar o papel do ativo é recusado", async () => {
    const [ativo, banido] = await freshAdmins(2);
    const ban = await banUser(handle.db, { userId: banido!, actorId: ativo!, reason: "fora" });
    expect(ban.ok).toBe(true);
    expect(await revokeRoleGuarded(handle.db, ativo!, "admin")).toBe("last_admin");
  });

  it("admin banido pode perder o papel quando resta algum ativo", async () => {
    const [ativo, banido] = await freshAdmins(2);
    await banUser(handle.db, { userId: banido!, actorId: ativo!, reason: "fora" });
    expect(await revokeRoleGuarded(handle.db, banido!, "admin")).toBe("revoked");
    expect(await activeAdmins()).toBe(1);
  });

  it("banir contra tirar papel, 20 rodadas: sempre um admin ativo no fim, sem 40P01", async () => {
    for (let round = 0; round < 20; round++) {
      const [a, b] = await freshAdmins(2);
      // B bane A enquanto A tira o papel de B: só um dos dois pode valer.
      const results = await Promise.allSettled([
        banUser(handle.db, { userId: a!, actorId: b!, reason: "cruzado" }),
        revokeRoleGuarded(handle.db, b!, "admin"),
      ]);
      expect(failures(results), `rodada ${round}`).toEqual([]);
      expect(await activeAdmins(), `rodada ${round}`).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);

  it("tirar papel contra tirar papel, 20 rodadas: uma sai, a outra é recusada como último admin, sem 40P01", async () => {
    for (let round = 0; round < 20; round++) {
      const [a, b] = await freshAdmins(2);
      const results = await Promise.allSettled([revokeRoleGuarded(handle.db, a!, "admin"), revokeRoleGuarded(handle.db, b!, "admin")]);
      expect(failures(results), `rodada ${round}`).toEqual([]);
      const outcomes = results.map((r) => (r as PromiseFulfilledResult<string>).value).sort();
      expect(outcomes, `rodada ${round}`).toEqual(["last_admin", "revoked"]);
      expect(await activeAdmins(), `rodada ${round}`).toBe(1);
    }
  }, 120_000);
});
