import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITY_SETS, defineAbilityFor, type Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, loadAccess, runMigrations, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste da migração de capacidades não pode ser pulado");

const journal = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8")) as {
  entries: { idx: number; tag: string }[];
};
/** Migração que cria `user_capabilities` (DDL) e a que dá o conjunto a caller e staff (backfill). */
const DDL = journal.entries.find((e) => e.tag.endsWith("_user_capabilities"))!;
const BACKFILL = journal.entries.find((e) => e.tag.endsWith("_backfill_capabilities_from_roles"))!;

/** Pasta de migrations só com as `count` primeiras: o migrator do Drizzle aplica essas e para. */
function folderWith(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), "ah-migracao-"));
  mkdirSync(join(dir, "meta"));
  const entries = journal.entries.slice(0, count);
  writeFileSync(join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const e of entries) copyFileSync(join(fileURLToPath(new URL("../migrations/", import.meta.url)), `${e.tag}.sql`), join(dir, `${e.tag}.sql`));
  return dir;
}

/** Regras CASL como texto ordenado: duas pessoas com as mesmas regras batem linha por linha. */
const rulesOf = (roles: readonly Role[], capabilities: readonly string[], id: string) =>
  defineAbilityFor({ id, roles, capabilities }).rules.map((rule) => JSON.stringify(rule)).sort();

/**
 * Migração das capacidades (TASK-052.02, AC1 e AC2): aplica tudo até antes da DDL, põe no banco quem é caller,
 * staff, os dois, só membro, admin e alguém sem papel, aplica o resto e compara, pessoa por pessoa, a permissão
 * de antes (o conjunto do papel, como o código fazia) com a de depois (o que está gravado). Nada pode sumir nem sobrar.
 */
describe.skipIf(!baseUrl)("migração das capacidades por pessoa (TASK-052.02, AC1 e AC2)", () => {
  let handle: DbHandle;
  let url: string;
  const folders: string[] = [];

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_cap_migracao`;
    target.pathname = `/${name}`;
    url = target.toString();
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    handle = createDb(url);
    // Antes da DDL: o banco tem só o que já existia.
    folders.push(folderWith(DDL.idx));
    await migrate(handle.db, { migrationsFolder: folders[0]! });
  }, 120_000);

  afterAll(async () => {
    await handle?.close();
    for (const dir of folders) rmSync(dir, { recursive: true, force: true });
  });

  it("nenhuma pessoa ganha nem perde acesso, e nenhuma linha de user_roles some", async () => {
    const roleRows = async () => (await handle.db.execute<{ n: number }>(sql`select count(*)::int as n from user_roles`))[0]!.n;

    // Quem tem cada papel, do jeito que o banco já tinha antes da migração.
    const people: { key: string; roles: Role[] }[] = [
      { key: "caller", roles: ["member", "caller"] },
      { key: "staff", roles: ["member", "staff"] },
      { key: "ambos", roles: ["member", "caller", "staff"] },
      { key: "so-membro", roles: ["member"] },
      { key: "admin", roles: ["member", "admin"] },
      { key: "sem-papel", roles: [] },
    ];
    const ids = new Map<string, string>();
    const [adminRow] = await handle.db.execute<{ id: string }>(sql`insert into users (discord_id, discord_username) values ('950000000000000101', 'fundador') returning id`);
    ids.set("fundador", adminRow!.id);
    for (const [index, person] of people.entries()) {
      const [row] = await handle.db.execute<{ id: string }>(sql`insert into users (discord_id, discord_username) values (${`95000000000000011${index}`}, ${person.key}) returning id`);
      ids.set(person.key, row!.id);
    }
    const founder = ids.get("fundador")!;
    for (const person of people) {
      const userId = ids.get(person.key)!;
      for (const role of person.roles) {
        await handle.db.execute(sql`insert into user_roles (user_id, role, granted_by, granted_at) values (${userId}, ${role}::role, ${founder}, '2026-09-01T10:00:00Z')`);
      }
    }
    const before = new Map(people.map((p) => [p.key, rulesOf(p.roles, p.roles.flatMap((r) => (r === "caller" || r === "staff" ? [...CAPABILITY_SETS[r]] : [])), ids.get(p.key)!)]));
    const rowsBefore = await roleRows();

    // Aplica o resto: a DDL e o backfill, do jeito que o runMigrations de produção faria.
    await runMigrations(url);
    expect(await roleRows()).toBe(rowsBefore);

    for (const person of people) {
      const access = await loadAccess(handle.db, ids.get(person.key)!);
      expect(access.roles.sort()).toEqual([...person.roles].sort());
      expect(rulesOf(access.roles, access.capabilities, ids.get(person.key)!), person.key).toEqual(before.get(person.key));
    }

    // Quem era caller ou staff ganhou o conjunto gravado com quem concedeu e quando (granted_by e granted_at do papel).
    const grantedBy = await handle.db.execute<{ capability: string; granted_by: string; granted_at: Date }>(
      sql`select capability, granted_by, granted_at from user_capabilities where user_id = ${ids.get("caller")!} order by capability`,
    );
    expect(grantedBy.map((r) => r.capability)).toEqual([...CAPABILITY_SETS.caller].sort());
    expect(grantedBy.every((r) => r.granted_by === founder)).toBe(true);
    expect(new Date(grantedBy[0]!.granted_at).toISOString()).toBe("2026-09-01T10:00:00.000Z");
    expect(BACKFILL.idx).toBeGreaterThan(DDL.idx);
  }, 120_000);
});
