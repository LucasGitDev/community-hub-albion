import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, getLedgerBalance, getLootSplit, reversePaidInGame, runMigrations, type DbHandle } from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste do preenchimento não pode ser pulado");

/** Última migration antes da TASK-097: o banco para aqui, recebe dados no formato antigo e só então avança. */
const LAST_OLD_IDX = 31;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [OWNER, PLAYER, STAFF] = [id(1), id(2), id(3)];
const AT = "2026-05-01T22:00:00.000Z";
const NOTE = (split: string) => `Pago no jogo na divisão do loot split ${split}`;
const MEMO = "Sacado: pago no jogo na divisão do loot split";

describe.skipIf(!baseUrl)("preenchimento dos saques pagos no jogo antigos (TASK-097, AC#7)", () => {
  let handle: DbHandle;
  let folder: string;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_paid_backfill`;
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

  /** Uma leva confirmada como o código antigo deixava: linhas, créditos e saques sem nenhuma coluna de ligação. */
  async function seedSplit(n: number, lines: { user: string; amount: number; paid: boolean }[], cut: number) {
    const [event, split] = [id(100 + n), id(200 + n)];
    const total = lines.reduce((s, l) => s + l.amount, cut);
    await run(`insert into events (id, code, template_id, name, status, owner_user_id, started_at, finished_at, archived_at) values ('${event}', 'K${n + 1}T${n + 1}', (select id from event_templates limit 1), 'Antigo ${n}', 'archived', '${OWNER}', '${AT}', '${AT}', '${AT}')`);
    await run(`insert into loot_splits (id, event_id, total_silver, fee_type, fee_value) values ('${split}', '${event}', ${total}, 'fixed', ${cut})`);
    for (const [i, line] of lines.entries())
      await run(
        `insert into loot_split_lines (id, split_id, discord_user_id, user_id, signed_up, presence_ms, presence_bp, share_bp, amount_silver) values ('${id(1000 * n + i)}', '${split}', '90000000000000000${i}', '${line.user}', true, 1, 10000, ${Math.floor(10000 / lines.length)}, ${line.amount})`,
      );
    await run(`update loot_splits set status = 'confirmed', confirmed_at = '${AT}' where id = '${split}'`);
    const credit = (user: string, amount: number, kind: string) =>
      run(
        `insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id) values ('${user}', ${amount}, 'silver', '${kind}', 'loot_split', '${split}')`,
      );
    for (const line of lines) await credit(line.user, line.amount, "split_payout");
    await credit(OWNER, cut, "split_fee");
    let w = 0;
    for (const paid of [...lines.filter((l) => l.paid), { user: OWNER, amount: cut }])
      await seedWithdrawal(id(5000 + n * 10 + w++), paid.user, paid.amount, NOTE(split), MEMO, AT);
  }

  async function seedWithdrawal(withdrawal: string, user: string, amount: number, note: string, memo: string, at: string) {
    const [entry] = await handle.db.execute<{ id: string }>(
      sql`insert into ledger_entries (user_id, amount, currency, kind, reference_type, reference_id, memo) values (${user}, ${-amount}, 'silver', 'withdrawal', 'withdrawal', ${withdrawal}, ${memo}) returning id`,
    );
    await run(
      `insert into withdrawals (id, user_id, amount, status, ledger_entry_id, decided_by, decided_at, settled_by, settled_at, settlement_note, created_at) values ('${withdrawal}', '${user}', ${amount}, 'settled', '${entry!.id}', '${STAFF}', '${at}', '${STAFF}', '${at}', '${note}', '${at}')`,
    );
  }

  async function seedOldData() {
    for (const [user, name] of [[OWNER, "dono"], [PLAYER, "jogador"], [STAFF, "staff"]] as const)
      await run(`insert into users (id, discord_id, discord_username) values ('${user}', '${user.slice(-12)}', '${name}')`);
    await run(`insert into event_templates (name, min_party_size) values ('Antigo', 1)`);
    // 1: o dono participou e levou também a taxa — dois saques dele na mesma leva.
    await seedSplit(1, [{ user: OWNER, amount: 450, paid: true }, { user: PLAYER, amount: 450, paid: true }], 100);
    // 2: empate, parte do dono igual à taxa, os dois pagos.
    await seedSplit(2, [{ user: OWNER, amount: 300, paid: true }], 300);
    // 3: empate e o dono desmarcado: o único saque dele é o da taxa (SP3).
    await seedSplit(3, [{ user: OWNER, amount: 200, paid: false }], 200);
    // Saque da fila com nota digitada à mão imitando a automática: não é de split.
    await seedWithdrawal(id(9999), PLAYER, 5, NOTE(id(201)), "Saque aprovado", "2026-05-02T10:00:00.000Z");
  }

  const links = async (split: string) =>
    (await handle.db.execute<{ user_id: string; amount: string; line: string | null }>(
      sql`select user_id, amount::text as amount, loot_split_line_id as line from withdrawals where loot_split_id = ${split} order by user_id, amount, loot_split_line_id nulls first`,
    )).map((r) => [r.user_id, r.amount, r.line]);

  it("liga cada saque antigo à leva e à linha, separando a taxa do dono", async () => {
    expect(await links(id(201))).toEqual([
      [OWNER, "100", null],
      [OWNER, "450", id(1000)],
      [PLAYER, "450", id(1001)],
    ]);
    expect(await links(id(202))).toEqual([
      [OWNER, "300", null],
      [OWNER, "300", id(2000)],
    ]);
    expect(await links(id(203))).toEqual([[OWNER, "200", null]]);
  });

  it("nota imitada à mão fica de fora", async () => {
    const [row] = await handle.db.execute<{ split: string | null }>(sql`select loot_split_id as split from withdrawals where id = ${id(9999)}`);
    expect(row!.split).toBeNull();
  });

  it("a leva antiga mostra quem recebeu e pode ser desfeita, com o evento arquivado", async () => {
    const split = (await getLootSplit(handle.db, id(201)))!;
    const all = [...split.lines.map((l) => l.payment!), split.ownerCut!.payment!];
    expect(all.map((p) => p.amount).sort()).toEqual(["100", "450", "450"]);
    const before = await getLedgerBalance(handle.db, OWNER, "silver");
    const result = await reversePaidInGame(handle.db, id(201), { withdrawalIds: all.map((p) => p.withdrawalId), reason: "leva antiga", actorUserId: STAFF });
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.reversed).toHaveLength(3);
    expect(await getLedgerBalance(handle.db, OWNER, "silver")).toBe(before + 550n);
  });
});
