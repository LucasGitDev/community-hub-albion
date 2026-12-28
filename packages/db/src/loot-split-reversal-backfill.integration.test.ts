import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste do preenchimento do estorno não pode ser pulado");

/** Última migration antes da TASK-098 (0032): o banco para aqui, recebe dados no formato antigo e só então avança. */
const LAST_OLD_IDX = 32;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [OWNER, PLAYER, STAFF, OTHER] = [id(1), id(2), id(3), id(4)];
const AT = "2026-05-01T22:00:00.000Z";
const REVERSED_AT = "2026-05-02T09:30:00.000Z";

describe.skipIf(!baseUrl)("preenchimento das levas estornadas antes da TASK-098 (AC#7)", () => {
  let handle: DbHandle;
  let folder: string;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_reversal_backfill`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();

    folder = mkdtempSync(join(tmpdir(), "old-migrations-"));
    cpSync(fileURLToPath(new URL("../migrations/", import.meta.url)), folder, { recursive: true });
    const journalPath = join(folder, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= LAST_OLD_IDX) }));
    handle = createDb(target.toString());
    await migrate(handle.db, { migrationsFolder: folder });
    await seedOldData();
    await runMigrations(target.toString());
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  const run = (query: string) => handle.db.execute(sql.raw(query));

  /**
   * Leva confirmada como o código antigo deixava. `credits` são os créditos (um por pessoa). `reversed` diz
   * quais créditos têm estorno e de quem é o estorno: `createdBy` nulo é estorno de job.
   */
  async function seedSplit(n: number, credits: { user: string; amount: number }[], reversed: { credit: number; createdBy: string | null; memo: string | null; at: string }[] | null) {
    const split = id(200 + n);
    const total = credits.reduce((s, c) => s + c.amount, 0);
    await run(`insert into events (id, code, template_id, name, status, owner_user_id, started_at, finished_at, archived_at) values ('${id(100 + n)}', 'K${n + 1}T${n + 1}', (select id from event_templates limit 1), 'Estorno ${n}', 'archived', '${OWNER}', '${AT}', '${AT}', '${AT}')`);
    await run(
      `insert into loot_splits (id, event_id, status, total_silver, fee_type, fee_value, confirmed_at) values ('${split}', '${id(100 + n)}', 'confirmed', ${total}, 'fixed', 0, '${AT}')`,
    );
    const entries: string[] = [];
    for (const credit of credits) {
      const [row] = await handle.db.execute<{ id: string }>(
        sql`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id) values (${credit.user}, ${credit.amount}, 'silver', 'split_payout', 'loot_split', ${split}) returning id`,
      );
      entries.push(row!.id);
    }
    for (const r of reversed ?? []) {
      const original = entries[r.credit]!;
      await handle.db.execute(
        sql`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id, reversal_of, created_by, memo, created_at) select user_id, -amount, currency, 'reversal', 'loot_split', ${split}, id, ${r.createdBy}, ${r.memo}, ${r.at} from ledger_entries where id = ${original}`,
      );
    }
  }

  /** Estorno do débito de um saque pago no jogo: aponta para `withdrawal`, não para a leva, e não conta. */
  async function seedWithdrawalReversal() {
    const split = id(205);
    await run(`insert into events (id, code, template_id, name, status, owner_user_id, started_at, finished_at, archived_at) values ('${id(105)}', 'K6T6', (select id from event_templates limit 1), 'Estorno 5', 'archived', '${OWNER}', '${AT}', '${AT}', '${AT}')`);
    await run(`insert into loot_splits (id, event_id, status, total_silver, fee_type, fee_value, confirmed_at) values ('${split}', '${id(105)}', 'confirmed', 300, 'fixed', 0, '${AT}')`);
    await run(`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id) values ('${PLAYER}', 300, 'silver', 'split_payout', 'loot_split', '${split}')`);
    const [debit] = await handle.db.execute<{ id: string }>(
      sql`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id) values (${PLAYER}, -300, 'silver', 'withdrawal', 'withdrawal', ${id(7000)}) returning id`,
    );
    await handle.db.execute(
      sql`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id, reversal_of, memo) values (${PLAYER}, 300, 'silver', 'reversal', 'withdrawal', ${id(7000)}, ${debit!.id}, 'Pagamento no jogo desfeito: x')`,
    );
  }

  async function seedOldData() {
    for (const [user, name] of [[OWNER, "dono"], [PLAYER, "jogador"], [STAFF, "staff"], [OTHER, "outro"]] as const)
      await run(`insert into users (id, discord_id, discord_username) values ('${user}', '${user.slice(-12)}', '${name}')`);
    await run(`insert into event_templates (name, min_party_size) values ('Estorno', 1)`);
    // 1: duas pessoas, as duas creditadas e estornadas pela staff, com o mesmo instante e motivo.
    await seedSplit(1, [{ user: PLAYER, amount: 450 }, { user: OWNER, amount: 100 }], [
      { credit: 0, createdBy: STAFF, memo: "loot errado", at: REVERSED_AT },
      { credit: 1, createdBy: STAFF, memo: "loot errado", at: REVERSED_AT },
    ]);
    // 2: só um dos dois créditos estornado: a leva não está estornada, e não pode aparecer como tal.
    await seedSplit(2, [{ user: PLAYER, amount: 300 }, { user: OTHER, amount: 300 }], [{ credit: 0, createdBy: STAFF, memo: "parcial", at: REVERSED_AT }]);
    // 3: estornada por job (sem ator) e com memo vazio: motivo recebe a frase de origem.
    await seedSplit(3, [{ user: PLAYER, amount: 200 }], [{ credit: 0, createdBy: null, memo: "  ", at: REVERSED_AT }]);
    // 4: confirmada e nunca estornada.
    await seedSplit(4, [{ user: OTHER, amount: 150 }], null);
    // 5: só o estorno do débito do saque pago no jogo, sem estorno de crédito: não é leva estornada.
    await seedWithdrawalReversal();
  }

  const row = async (split: string) =>
    (await handle.db.execute<{ status: string; reversed_at: string | null; reversed_by: string | null; reversal_reason: string | null }>(
      sql`select status, reversed_at, reversed_by, reversal_reason from loot_splits where id = ${split}`,
    ))[0]!;

  it("marca a leva com todos os créditos estornados, com data, autor e motivo do último estorno", async () => {
    const r = await row(id(201));
    expect(r.status).toBe("confirmed");
    expect(new Date(r.reversed_at!).toISOString()).toBe(REVERSED_AT);
    expect(r.reversed_by).toBe(STAFF);
    expect(r.reversal_reason).toBe("loot errado");
  });

  it("leva com estorno parcial não é marcada como estornada", async () => {
    expect(await row(id(202))).toMatchObject({ status: "confirmed", reversed_at: null, reversed_by: null, reversal_reason: null });
  });

  it("estorno de job não tem autor, e motivo vazio recebe a frase de origem; a leva continua válida pelo check", async () => {
    expect(await row(id(203))).toMatchObject({
      status: "confirmed",
      reversed_by: null,
      reversal_reason: "Estorno anterior à TASK-098, sem motivo registrado",
    });
    expect((await row(id(203))).reversed_at).not.toBeNull();
  });

  it("leva nunca estornada e estorno só do débito do saque ficam de fora", async () => {
    expect(await row(id(204))).toMatchObject({ reversed_at: null });
    expect(await row(id(205))).toMatchObject({ reversed_at: null, reversal_reason: null });
  });

  it("o check recusa estorno incompleto: data sem motivo", async () => {
    await expect(run(`update loot_splits set reversed_at = now() where id = '${id(204)}'`)).rejects.toThrow();
  });
});
