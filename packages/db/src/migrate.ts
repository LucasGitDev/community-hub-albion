import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client.js";

/** Pasta de migrations do pacote; mesma posição relativa a partir de src/ e dist/. */
export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Chave do lock consultivo global que serializa migrations concorrentes. Dois servidores subindo ao mesmo
 * tempo disputariam o mesmo DDL (ex.: "already exists" na criação do schema do migrator). O segundo só
 * migra depois que o primeiro solta o lock, quando já não há nada pendente.
 */
export const MIGRATION_LOCK_KEY = 4010251007;

/** Aplica migrations pendentes. Idempotente e seguro sob concorrência (lock consultivo). */
export async function runMigrations(databaseUrl: string): Promise<void> {
  // max: 1 garante que lock, migrate e unlock usam a mesma conexão: lock de sessão só vale nela.
  const { db, close } = createDb(databaseUrl, { max: 1 });
  try {
    await db.execute(sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`);
    try {
      await migrate(db, { migrationsFolder });
    } finally {
      // Libera mesmo se a migration falhou. Se o unlock também falhar, close() encerra a conexão e o lock cai com ela.
      await db.execute(sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`);
    }
  } finally {
    await close();
  }
}
