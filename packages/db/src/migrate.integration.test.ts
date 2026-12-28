import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb } from "./client.js";
import { MIGRATION_LOCK_KEY, runMigrations } from "./migrate.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste de migração com trava não pode ser pulado");

const journal = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8")) as {
  entries: unknown[];
};

describe.skipIf(!baseUrl)("runMigrations sob concorrência (TASK-104, AC#2)", () => {
  /** Banco próprio da suite, recriado vazio. Segue a convenção: `<base>_<sufixo>`, derrubado pelo teardown do run. */
  async function freshDatabase(suffix: string): Promise<string> {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_${suffix}`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    return target.toString();
  }

  it("dois servidores migrando o mesmo banco vazio ao mesmo tempo aplicam tudo, sem erro", async () => {
    for (let round = 0; round < 3; round++) {
      const url = await freshDatabase(`migrar_corrida_${round}`);
      await expect(Promise.all([runMigrations(url), runMigrations(url)])).resolves.toEqual([undefined, undefined]);

      const handle = createDb(url, { max: 1 });
      try {
        const [row] = await handle.db.execute<{ count: number }>(sql`select count(*)::int as count from drizzle.__drizzle_migrations`);
        expect(row?.count).toBe(journal.entries.length);
      } finally {
        await handle.close();
      }
    }
  }, 120_000);

  it("migration que falha não deixa o lock preso: a próxima conexão consegue o lock", async () => {
    const url = await freshDatabase("migrar_falha");
    // A 0000 cria app_meta; uma tabela com esse nome antes faz a migration falhar de propósito.
    const pre = createDb(url, { max: 1 });
    await pre.db.execute(sql`create table app_meta (x int)`);
    await pre.close();

    await expect(runMigrations(url)).rejects.toThrow();

    const probe = createDb(url, { max: 1 });
    try {
      const [row] = await probe.db.execute<{ locked: boolean }>(sql`select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as locked`);
      expect(row?.locked).toBe(true);
      await probe.db.execute(sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`);
    } finally {
      await probe.close();
    }
  }, 60_000);
});
