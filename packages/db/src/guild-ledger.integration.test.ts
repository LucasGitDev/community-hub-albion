import { randomUUID } from "node:crypto";
import { guildLedgerPeriod } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  createEvent,
  listEventRoles,
  listGuildLedger,
  reverseLedgerEntry,
  runMigrations,
  saveEventTemplate,
  schema,
  upsertUserByDiscordId,
  type DbHandle,
  type GuildLedgerFilters,
  type GuildLedgerRow,
} from "./index.js";

/**
 * Extrato geral da guilda (TASK-099) contra Postgres real. O que estes testes provam e nenhuma leitura de
 * código prova: o evento sai da origem (leva, saque pago no jogo, evento direto), o filtro de evento pega
 * exatamente o que o evento gerou, estorno e original apontam um para o outro nos dois sentidos, a paginação
 * não pula nem repete lançamento no mesmo instante, e origem que não é uuid não derruba a consulta.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do extrato da guilda não podem ser pulados");

describe.skipIf(!baseUrl)("extrato geral da guilda (TASK-099, Postgres real)", () => {
  let handle: DbHandle;
  let seq = 0;
  /** Ids por nome curto do cenário (cA1 = crédito da leva A, etc.). Preenchido no beforeAll. */
  const id: Record<string, string> = {};
  const all: string[] = [];

  const person = async (nick: string) => {
    const discordId = `97000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `guild${seq}` });
    await handle.db.execute(sql`update users set game_nick = ${nick} where id = ${user.id}`);
    return user.id;
  };

  /** Insere um lançamento direto, com instante fixo quando o cenário precisa de data. */
  const entry = async (input: {
    userId: string;
    amount: bigint;
    currency?: "silver" | "buffunfa";
    kind: typeof schema.ledgerEntries.$inferInsert.kind;
    referenceType?: typeof schema.ledgerEntries.$inferInsert.referenceType;
    referenceId?: string | null;
    createdBy?: string | null;
    memo?: string | null;
    createdAt?: Date;
  }): Promise<string> => {
    const [row] = await handle.db
      .insert(schema.ledgerEntries)
      .values({
        userId: input.userId,
        amount: input.amount,
        currency: input.currency ?? "silver",
        kind: input.kind,
        referenceType: input.referenceType ?? null,
        referenceId: input.referenceId ?? null,
        createdBy: input.createdBy ?? null,
        memo: input.memo ?? null,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      })
      .returning({ id: schema.ledgerEntries.id });
    all.push(row!.id);
    return row!.id;
  };

  /** Estorna e devolve o id do estorno (o `reverseLedgerEntry` não aceita falha aqui). */
  const reverse = async (entryId: string) => {
    const result = await reverseLedgerEntry(handle.db, entryId, { reason: "estorno do teste", actorUserId: id.owner });
    if (!result.ok) throw new Error(result.reason);
    all.push(result.entry.id);
    return result.entry.id;
  };

  const list = (filters: GuildLedgerFilters = {}) => listGuildLedger(handle.db, filters, { limit: 200 });
  const idsOf = (rows: GuildLedgerRow[]) => rows.map((r) => r.id).sort();
  const expectIds = (rows: GuildLedgerRow[], names: string[]) => expect(idsOf(rows)).toEqual(names.map((n) => id[n]!).sort());

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_guild_ledger`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    id.owner = await person("Dono");
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Extrato",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!saved.ok) throw new Error(saved.reason);
    const templateId = saved.template.id;

    const newEvent = async (name: string) => {
      const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: id.owner!, createdBy: id.owner! });
      if (!created.ok) throw new Error(created.reason);
      return created.event.id;
    };
    id.evA = await newEvent("Evento A");
    id.evB = await newEvent("Evento B");

    const splitOf = async (eventId: string) => {
      const [row] = await handle.db
        .insert(schema.lootSplits)
        .values({
          eventId,
          status: "confirmed",
          totalSilver: 1000n,
          feeType: "percent",
          feeValue: 0n,
          feeSilver: 0n,
          residualSilver: 0n,
          confirmedBy: id.owner!,
          confirmedAt: new Date(),
        })
        .returning({ id: schema.lootSplits.id });
      return row!.id;
    };
    const splitA = await splitOf(id.evA!);
    const splitB = await splitOf(id.evB!);

    id.p1 = await person("Alfa");
    id.p2 = await person("Beta");
    id.p3 = await person("Gama");
    const owner = id.owner!;

    // Evento A: crédito da leva, taxa da leva, saque pago no jogo (depois desfeito), leva estornada,
    // e Buffunfa do evento (presença e taxa de entrada).
    id.cA1 = await entry({ userId: id.p1!, amount: 100n, kind: "split_payout", referenceType: "loot_split", referenceId: splitA, createdBy: owner, memo: "Split A" });
    id.cA2 = await entry({ userId: owner, amount: 20n, kind: "split_fee", referenceType: "loot_split", referenceId: splitA, createdBy: owner });
    const withdrawalA = randomUUID();
    id.pA3 = await entry({ userId: id.p2!, amount: -50n, kind: "withdrawal", referenceType: "withdrawal", referenceId: withdrawalA, createdBy: owner, memo: "Pago no jogo" });
    await handle.db.insert(schema.withdrawals).values({
      id: withdrawalA,
      userId: id.p2!,
      amount: 50n,
      status: "settled",
      ledgerEntryId: id.pA3,
      decidedBy: owner,
      decidedAt: new Date(),
      settledBy: owner,
      settledAt: new Date(),
      settlementNote: "Pago no jogo",
      lootSplitId: splitA,
    });
    id.dA4 = await entry({ userId: id.p3!, amount: 70n, kind: "split_payout", referenceType: "loot_split", referenceId: splitA, createdBy: owner });
    id.rA4 = await reverse(id.dA4);
    id.fA5 = await entry({ userId: id.p1!, amount: 30n, currency: "buffunfa", kind: "event_attendance", referenceType: "event", referenceId: id.evA });
    id.fA6 = await entry({ userId: id.p2!, amount: -10n, currency: "buffunfa", kind: "entry_fee", referenceType: "event", referenceId: id.evA });
    id.rP = await reverse(id.pA3);

    // Evento B: crédito de outra leva e presença de outro evento. Saque comum, sem leva, não tem evento.
    id.bB1 = await entry({ userId: id.p1!, amount: 999n, kind: "split_payout", referenceType: "loot_split", referenceId: splitB, createdBy: owner });
    const withdrawalPlain = randomUUID();
    id.wB2 = await entry({ userId: id.p3!, amount: -40n, kind: "withdrawal", referenceType: "withdrawal", referenceId: withdrawalPlain, createdBy: owner });
    await handle.db.insert(schema.withdrawals).values({
      id: withdrawalPlain,
      userId: id.p3!,
      amount: 40n,
      status: "settled",
      ledgerEntryId: id.wB2,
      decidedBy: owner,
      decidedAt: new Date(),
      settledBy: owner,
      settledAt: new Date(),
      settlementNote: "Saque comum",
      lootSplitId: null,
    });
    id.eB3 = await entry({ userId: id.p2!, amount: 5n, currency: "buffunfa", kind: "event_attendance", referenceType: "event", referenceId: id.evB });

    // Sem evento: ajuste da manutenção (origem manual, sem autor) e origem `event` com id que não é uuid.
    // Os dois instantes marcam a virada do dia: 23:59:59 do dia 9 e 00:00:00 do dia 10, em Brasília.
    id.m1 = await entry({
      userId: id.p1!,
      amount: -5n,
      kind: "adjustment",
      referenceType: "manual",
      referenceId: "maintenance",
      createdAt: new Date("2026-03-10T02:59:59Z"),
      memo: "ajuste da manutenção",
    });
    id.nu1 = await entry({ userId: id.p2!, amount: 1n, kind: "adjustment", referenceType: "event", referenceId: "nao-e-uuid", createdAt: new Date("2026-03-10T03:00:00Z") });

    // Sete lançamentos no mesmo instante: a paginação tem que atravessar o empate sem pular nem repetir.
    const same = new Date("2026-03-05T12:00:00Z");
    for (let i = 1; i <= 7; i++) id[`same${i}`] = await entry({ userId: owner, amount: 1n, kind: "adjustment", createdAt: same, memo: `mesmo instante ${i}` });
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("lista tudo, do mais novo para o mais antigo, com pessoa, valor em inteiro e moeda de cada linha", async () => {
    const page = await list();
    expect(page.entries).toHaveLength(all.length);
    expect(page.nextCursor).toBeNull();
    const times = page.entries.map((r) => r.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const cA1 = page.entries.find((r) => r.id === id.cA1)!;
    expect(cA1.person.name).toBe("Alfa");
    expect(cA1.amount).toBe(100n);
    expect(cA1.currency).toBe("silver");
    expect(cA1.author).toEqual({ id: id.owner, name: "Dono" });
    expect(page.entries.find((r) => r.id === id.fA5)!.currency).toBe("buffunfa");
  });

  it("filtra por pessoa, sozinha", async () => {
    expectIds((await list({ userId: id.p1! })).entries, ["cA1", "fA5", "bB1", "m1"]);
  });

  it("filtra por um tipo e por vários tipos", async () => {
    expectIds((await list({ kind: ["split_payout"] })).entries, ["cA1", "dA4", "bB1"]);
    expectIds((await list({ kind: ["split_payout", "withdrawal"] })).entries, ["cA1", "dA4", "bB1", "pA3", "wB2"]);
  });

  it("filtra por um lançamento só (entryId) e combina com os outros filtros como E", async () => {
    expectIds((await list({ entryId: id.rP! })).entries, ["rP"]);
    expectIds((await list({ entryId: id.cA1!, kind: ["withdrawal"] })).entries, []);
    expectIds((await list({ entryId: id.cA1!, kind: ["split_payout"] })).entries, ["cA1"]);
  });

  it("filtra por moeda: prata, Buffunfa e as duas (sem somar nada)", async () => {
    expectIds((await list({ currency: "buffunfa" })).entries, ["fA5", "fA6", "eB3"]);
    expect((await list({ currency: "silver" })).entries).toHaveLength(all.length - 3);
    expect((await list({ currency: "all" })).entries).toHaveLength(all.length);
  });

  it("filtra pelo período em dias de Brasília, inclusivo, com a virada do dia na meia-noite de Brasília", async () => {
    // m1 é 23:59:59 do dia 9 em Brasília; nu1 é 00:00:00 do dia 10.
    expectIds((await list(guildLedgerPeriod({ from: "2026-03-09", to: "2026-03-09" }))).entries, ["m1"]);
    expectIds((await list(guildLedgerPeriod({ from: "2026-03-10", to: "2026-03-10" }))).entries, ["nu1"]);
    expectIds((await list(guildLedgerPeriod({ from: "2026-03-09", to: "2026-03-10" }))).entries, ["m1", "nu1"]);
    expect((await list(guildLedgerPeriod({ from: "2026-03-11", to: "2026-03-11" }))).entries).toHaveLength(0);
  });

  it("filtro de evento traz crédito, taxa, pago no jogo, desfeito, estorno da leva e a Buffunfa do evento, e nada de outro evento", async () => {
    expectIds((await list({ eventId: id.evA! })).entries, ["cA1", "cA2", "pA3", "dA4", "rA4", "fA5", "fA6", "rP"]);
    expectIds((await list({ eventId: id.evB! })).entries, ["bB1", "eB3"]);
  });

  it("evento que não existe e o saque comum (sem leva) não entram em nenhum evento", async () => {
    expect((await list({ eventId: randomUUID() })).entries).toHaveLength(0);
    expect((await list({ eventId: id.evA! })).entries.find((r) => r.id === id.wB2)).toBeUndefined();
    expect((await list()).entries.find((r) => r.id === id.wB2)!.event).toBeNull();
  });

  it("combina filtros: pessoa + evento + moeda, e tipo + evento", async () => {
    expectIds((await list({ userId: id.p1!, eventId: id.evA!, currency: "buffunfa" })).entries, ["fA5"]);
    expectIds((await list({ kind: ["reversal"], eventId: id.evA! })).entries, ["rA4", "rP"]);
    expectIds((await list({ kind: ["withdrawal"], currency: "silver", eventId: id.evA! })).entries, ["pA3"]);
  });

  it("o evento vem da origem: split e saque ligado à leva mostram o evento, e o evento mostra nome e código", async () => {
    const rows = (await list()).entries;
    const row = (name: string) => rows.find((r) => r.id === id[name])!;
    expect(row("cA1").event).toMatchObject({ id: id.evA, name: "Evento A" });
    expect(row("cA1").event!.code).toMatch(/\S/);
    expect(row("pA3").event?.id).toBe(id.evA);
    expect(row("bB1").event?.id).toBe(id.evB);
    expect(row("fA5").event?.id).toBe(id.evA);
    expect(row("m1").event).toBeNull();
    expect(row("m1").author).toBeNull();
  });

  it("estorno e original ligados nos dois sentidos", async () => {
    const rows = (await list()).entries;
    const row = (name: string) => rows.find((r) => r.id === id[name])!;
    expect(row("pA3").reversedBy).toBe(id.rP);
    expect(row("rP").reversalOf).toBe(id.pA3);
    expect(row("dA4").reversedBy).toBe(id.rA4);
    expect(row("rA4").reversalOf).toBe(id.dA4);
    expect(row("cA1").reversedBy).toBeNull();
    expect(row("cA1").reversalOf).toBeNull();
    // Estorno herda a origem do original, então também pertence ao evento.
    expect(row("rP").event?.id).toBe(id.evA);
  });

  it("paginar com páginas de 2 não pula nem repete, mesmo com sete lançamentos no mesmo instante", async () => {
    const full = (await listGuildLedger(handle.db, {}, { limit: 200 })).entries.map((r) => r.id);
    const walked: string[] = [];
    let cursor: { createdAt: Date; id: string } | null = null;
    let pages = 0;
    do {
      const page = await listGuildLedger(handle.db, {}, { limit: 2, cursor });
      walked.push(...page.entries.map((r) => r.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(walked).toEqual(full);
    expect(new Set(walked).size).toBe(walked.length);
    expect(walked).toHaveLength(all.length);
    expect(pages).toBe(Math.ceil(all.length / 2));
    for (let i = 1; i <= 7; i++) expect(walked).toContain(id[`same${i}`]);
  });

  it("paginação com filtro de evento também não pula nem repete", async () => {
    const walked: string[] = [];
    let cursor: { createdAt: Date; id: string } | null = null;
    do {
      const page = await listGuildLedger(handle.db, { eventId: id.evA! }, { limit: 3, cursor });
      walked.push(...page.entries.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(walked.sort()).toEqual(["cA1", "cA2", "pA3", "dA4", "rA4", "fA5", "fA6", "rP"].map((n) => id[n]!).sort());
  });

  it("origem que não é uuid não quebra a consulta, nem com filtro de evento", async () => {
    expect((await list()).entries.find((r) => r.id === id.nu1)!.referenceId).toBe("nao-e-uuid");
    expect((await list({ eventId: id.evA! })).entries.some((r) => r.id === id.nu1)).toBe(false);
    expect((await list({ eventId: id.evB! })).entries).toHaveLength(2);
  });
});
