import { CURRENCIES, type Currency, type LedgerEntryKind, type LedgerReferenceType } from "@albion-hub/shared";
import { and, asc, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import type { EventTx } from "./events-repo.js";
import { memberNick } from "./member-nick.js";
import { events, ledgerEntries, lootSplits, users, withdrawals } from "./schema.js";

/** Handle de escrita: a conexão do pool ou a transação de quem chama (split, saque). */
type LedgerWriter = Database | EventTx;

/**
 * Ledger de prata (TASK-026). Regras que este módulo faz valer, junto com o banco:
 * - append-only: nada aqui faz UPDATE ou DELETE em `ledger_entries` (triggers rejeitam de qualquer jeito);
 * - valor é `bigint` inteiro (Q20): nenhum valor passa por `number`, nem o saldo;
 * - correção é estorno, no máximo um por lançamento (índice único parcial).
 *
 * Desde a TASK-056 a tabela guarda **duas moedas** (F6-1). O risco assumido lá é query que esqueça o
 * filtro e some prata com Buffunfa, e é por isso que **saldo e extrato exigem a moeda na assinatura**:
 * não existe leitura aqui que devolva um número sem alguém ter dito de que moeda ele é.
 */

const UNIQUE_VIOLATION = "23505";

function pgCode(error: unknown): string | undefined {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

export interface LedgerEntry {
  id: string;
  userId: string;
  /** Valor inteiro: positivo credita, negativo debita. */
  amount: bigint;
  /** Moeda do lançamento (F6-1). Saldo e extrato nunca cruzam moedas diferentes. */
  currency: Currency;
  kind: LedgerEntryKind;
  referenceType: LedgerReferenceType | null;
  referenceId: string | null;
  reversalOf: string | null;
  createdBy: string | null;
  memo: string | null;
  createdAt: Date;
}

const columns = {
  id: ledgerEntries.id,
  userId: ledgerEntries.userId,
  amount: ledgerEntries.amount,
  currency: ledgerEntries.currency,
  kind: ledgerEntries.kind,
  referenceType: ledgerEntries.referenceType,
  referenceId: ledgerEntries.referenceId,
  reversalOf: ledgerEntries.reversalOf,
  createdBy: ledgerEntries.createdBy,
  memo: ledgerEntries.memo,
  createdAt: ledgerEntries.createdAt,
};

export interface LedgerEntryInput {
  userId: string;
  /** Valor inteiro, diferente de zero. */
  amount: bigint;
  /** Moeda: obrigatória, sem default. Lançamento sem moeda declarada não existe (F6-2). */
  currency: Currency;
  /** `reversal` não entra aqui: estorno só nasce de `reverseLedgerEntry`. */
  kind: Exclude<LedgerEntryKind, "reversal">;
  reference?: { type: LedgerReferenceType; id: string } | null;
  createdBy?: string | null;
  memo?: string | null;
}

/** Grava um lançamento. `tx` permite lançar dentro da transação de quem chama (split, saque). */
export async function insertLedgerEntry(db: LedgerWriter, input: LedgerEntryInput): Promise<LedgerEntry> {
  const [row] = await db
    .insert(ledgerEntries)
    .values({
      userId: input.userId,
      amount: input.amount,
      currency: input.currency,
      kind: input.kind,
      referenceType: input.reference?.type ?? null,
      referenceId: input.reference?.id ?? null,
      createdBy: input.createdBy ?? null,
      memo: input.memo ?? null,
    })
    .returning(columns);
  return row!;
}

export type ReverseLedgerEntryResult = { ok: true; entry: LedgerEntry; original: LedgerEntry } | { ok: false; reason: "not_found" | "already_reversed" | "is_reversal" };

export interface ReverseLedgerEntryOptions {
  /** Motivo obrigatório: o estorno é a única correção possível, então ele precisa explicar. */
  reason: string;
  /** Quem estornou; null quando foi um job. */
  actorUserId?: string | null;
}

/**
 * Estorna um lançamento criando o inverso (`kind: reversal`, `reversal_of` = original). Nunca toca no
 * original (AC#2). Aceita uma transação: estornar um loot split inteiro (TASK-028) é tudo ou nada. O índice único parcial em `reversal_of` é quem resolve a corrida: dois estornos
 * simultâneos viram um `already_reversed`, mesmo em transações concorrentes.
 *
 * Estorno de estorno é recusado (`is_reversal`): re-creditar é um lançamento novo, não uma correção.
 */
export async function reverseLedgerEntry(db: LedgerWriter, entryId: string, options: ReverseLedgerEntryOptions): Promise<ReverseLedgerEntryResult> {
  const [original] = await db.select(columns).from(ledgerEntries).where(eq(ledgerEntries.id, entryId));
  if (!original) return { ok: false, reason: "not_found" };
  if (original.kind === "reversal") return { ok: false, reason: "is_reversal" };
  try {
    const [row] = await db
      .insert(ledgerEntries)
      .values({
        userId: original.userId,
        amount: -original.amount,
        // Estorno herda a moeda do original: corrigir prata com Buffunfa não seria correção.
        currency: original.currency,
        kind: "reversal",
        referenceType: original.referenceType,
        referenceId: original.referenceId,
        reversalOf: original.id,
        createdBy: options.actorUserId ?? null,
        memo: options.reason,
      })
      .returning(columns);
    return { ok: true, entry: row!, original };
  } catch (error) {
    if (pgCode(error) === UNIQUE_VIOLATION) return { ok: false, reason: "already_reversed" };
    throw error;
  }
}

/**
 * Saldo do usuário **numa moeda**: soma feita no banco e devolvida como `bigint` (o driver lê int8 como
 * BigInt), nunca como number — acima de 2^53 o JS perderia prata (AC#3). Pode ser negativo (Q24).
 *
 * A moeda é parâmetro obrigatório de propósito (F6-1): não existe assinatura aqui que devolva "o saldo"
 * sem dizer de quê, então nenhuma chamada consegue somar prata com Buffunfa por esquecimento.
 */
export async function getLedgerBalance(db: Database | EventTx, userId: string, currency: Currency): Promise<bigint> {
  const rows = await db.execute<{ balance: bigint }>(
    sql`select coalesce(sum(${ledgerEntries.amount}), 0)::int8 as balance from ${ledgerEntries} where ${ledgerEntries.userId} = ${userId} and ${ledgerEntries.currency} = ${currency}`,
  );
  return rows[0]?.balance ?? 0n;
}

/** Um saldo por moeda, **nunca somados** (F6-27): o cabeçalho do extrato e o chip do header mostram os dois lado a lado. */
export type LedgerBalances = Record<Currency, bigint>;

/**
 * Os saldos de todas as moedas numa consulta só, agrupados pelo banco. Existe para a tela que mostra as
 * duas moedas juntas não fazer uma ida por moeda — e devolve um número por moeda, nunca um total.
 */
export async function getLedgerBalancesByCurrency(db: Database | EventTx, userId: string): Promise<LedgerBalances> {
  const out = Object.fromEntries(CURRENCIES.map((c) => [c, 0n])) as LedgerBalances;
  const rows = await db
    .select({ currency: ledgerEntries.currency, total: sql<bigint>`coalesce(sum(${ledgerEntries.amount}), 0)::int8` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.userId, userId))
    .groupBy(ledgerEntries.currency);
  for (const row of rows) out[row.currency] = BigInt(row.total);
  return out;
}

/**
 * Filtro de moeda do extrato: uma moeda, ou `"all"` para a lista cronológica com as duas (F6-27). É a
 * **única** leitura que aceita mais de uma moeda, e mesmo assim exige a escolha explícita — cada linha
 * carrega a sua moeda, então nada aqui vira um total misturado.
 */
export type CurrencyFilter = Currency | "all";

const currencyWhere = (filter: CurrencyFilter) => (filter === "all" ? inArray(ledgerEntries.currency, [...CURRENCIES]) : eq(ledgerEntries.currency, filter));

export interface LedgerPageQuery {
  /** Máximo de lançamentos (1..200, default 50). */
  limit?: number;
  /** Continua o extrato depois deste lançamento (mais novo → mais antigo). */
  cursor?: { createdAt: Date; id: string } | null;
}

export interface LedgerPage {
  entries: LedgerEntry[];
  /** Cursor da próxima página; null quando acabou. */
  nextCursor: { createdAt: Date; id: string } | null;
}

/**
 * Keyset "antes do cursor" comparando com o timestamp **da própria linha do cursor**, lido no banco (TASK-082).
 *
 * O cursor carrega `createdAt` como `Date`, e o `Date` do JavaScript só guarda milissegundo, enquanto o
 * Postgres grava microssegundo. Comparar com o valor truncado deixava de fora toda linha entre o truncado e o
 * real — no teste, 3 de 5 lançamentos sumiam, e é exatamente o caso do crédito e do saque pago no jogo, que
 * nascem na mesma transação com timestamp idêntico (TASK-081). A subconsulta pega o par exato, e a comparação
 * de tupla segue a mesma ordem do `orderBy` (`created_at desc, id desc`).
 */
function beforeCursor(cursorId: string): SQL {
  return sql`(${ledgerEntries.createdAt}, ${ledgerEntries.id}) < (select ${ledgerEntries.createdAt}, ${ledgerEntries.id} from ${ledgerEntries} where ${ledgerEntries.id} = ${cursorId})`;
}

const MAX_PAGE = 200;
const DEFAULT_PAGE = 50;

/** Extrato do usuário numa moeda (ou `"all"`), do mais novo para o mais antigo, paginado por keyset (`created_at`, `id`). */
export async function listLedgerEntries(db: Database, userId: string, currency: CurrencyFilter, query: LedgerPageQuery = {}): Promise<LedgerPage> {
  const limit = Math.min(Math.max(query.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  const cursor = query.cursor;
  const before = cursor
    ? beforeCursor(cursor.id)
    : undefined;
  const rows = await db
    .select(columns)
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.userId, userId), currencyWhere(currency), before))
    .orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id))
    .limit(limit + 1);
  const entries = rows.slice(0, limit);
  const last = entries.at(-1);
  return { entries, nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null };
}

/** Lançamentos de uma origem (evento, split, saque), do mais antigo para o mais novo. */
export async function listLedgerEntriesByReference(db: LedgerWriter, type: LedgerReferenceType, id: string): Promise<LedgerEntry[]> {
  return db
    .select(columns)
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.referenceType, type), eq(ledgerEntries.referenceId, id)))
    .orderBy(asc(ledgerEntries.createdAt), asc(ledgerEntries.id));
}

/** Um lançamento com o nome de quem lançou já resolvido. `author` é null quando ninguém assinou (job, manutenção). */
export interface LedgerEntryWithAuthor extends LedgerEntry {
  author: { id: string; name: string } | null;
}

export interface LedgerPageWithAuthor {
  entries: LedgerEntryWithAuthor[];
  nextCursor: { createdAt: Date; id: string } | null;
}

/**
 * Mesmo extrato de `listLedgerEntries`, com o autor do lançamento resolvido num `left join` (TASK-051).
 *
 * Existe separado porque só a leitura da staff precisa do autor: o extrato do próprio membro (TASK-031)
 * responde "cadê minha prata", e a staff responde "quem mexeu nisso". Mesmo keyset, mesmos limites — a
 * paginação é a daqui, não uma segunda versão dela.
 *
 * `created_by` é nulo de propósito em lançamento sem gente por trás (ajuste do namespace de manutenção,
 * TASK-048): a tela distingue isso pela origem `manual/maintenance`, não inventando um nome aqui.
 */
export async function listLedgerEntriesWithAuthor(db: Database, userId: string, currency: CurrencyFilter, query: LedgerPageQuery = {}): Promise<LedgerPageWithAuthor> {
  const limit = Math.min(Math.max(query.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  const cursor = query.cursor;
  const before = cursor
    ? beforeCursor(cursor.id)
    : undefined;
  const rows = await db
    .select({ ...columns, authorId: users.id, authorName: memberNick(users) })
    .from(ledgerEntries)
    .leftJoin(users, eq(users.id, ledgerEntries.createdBy))
    .where(and(eq(ledgerEntries.userId, userId), currencyWhere(currency), before))
    .orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id))
    .limit(limit + 1);
  const entries = rows.slice(0, limit).map(({ authorId, authorName, ...entry }) => ({
    ...entry,
    author: authorId ? { id: authorId, name: authorName ?? "sem nome" } : null,
  }));
  const last = entries.at(-1);
  return { entries, nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null };
}

export interface SpendInput {
  userId: string;
  /** Moeda gasta. Prata continua passando pela fila de saque; esta porta é a do gasto direto (loja, taxa). */
  currency: Currency;
  /** Valor **positivo** do gasto. O débito no ledger é o negativo dele. */
  amount: bigint;
  kind: Exclude<LedgerEntryKind, "reversal">;
  reference?: { type: LedgerReferenceType; id: string } | null;
  createdBy?: string | null;
  memo?: string | null;
}

export type SpendResult =
  | { ok: true; entry: LedgerEntry; balance: bigint }
  | { ok: false; reason: "unknown_user" }
  | { ok: false; reason: "invalid_amount" }
  /** Saldo insuficiente: `balance` é o que havia **dentro** da transação, para a mensagem dizer o número certo. */
  | { ok: false; reason: "insufficient_funds"; balance: bigint };

/**
 * O núcleo do gasto, **dentro de uma transação de quem chama**. Existe separado de `spendCurrency`
 * porque a taxa de entrada (TASK-058) precisa cobrar e dar a vaga na **mesma** transação da inscrição:
 * abrir uma transação nova aqui deixaria a janela em que o débito passou e a vaga não.
 *
 * Ordem de travas em todo caminho que usa isto: **evento primeiro, usuário depois**. É a mesma em
 * `joinEventRole`, então dois inscritos concorrentes nunca travam em ordens opostas.
 */
export async function spendCurrencyTx(tx: EventTx, input: SpendInput): Promise<SpendResult> {
  if (input.amount <= 0n) return { ok: false, reason: "invalid_amount" };
  const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("update");
  if (!owner) return { ok: false as const, reason: "unknown_user" as const };
  const balance = await getLedgerBalance(tx, input.userId, input.currency);
  if (balance < input.amount) return { ok: false as const, reason: "insufficient_funds" as const, balance };
  const entry = await insertLedgerEntry(tx, {
    userId: input.userId,
    currency: input.currency,
    amount: -input.amount,
    kind: input.kind,
    reference: input.reference,
    createdBy: input.createdBy,
    memo: input.memo,
  });
  return { ok: true as const, entry, balance: balance - input.amount };
}

/**
 * Gasto que **não pode deixar o saldo negativo** (F6-7): compra na loja e taxa de entrada recusam em vez
 * de deixar o membro devendo por conta própria.
 *
 * O desenho é o mesmo do saque (TASK-030) e pelo mesmo motivo: a regra a serializar é sobre o saldo do
 * membro, não sobre o gasto. A linha do usuário é travada com `for update` e o saldo é **relido dentro da
 * transação** — dois gastos simultâneos de 30 com 50 de saldo terminam em um aprovado e um recusado, e
 * nunca nos dois passando.
 *
 * A exceção registrada é o ajuste/estorno da staff (F6-6/F6-7): ele **não** passa por aqui, vai direto no
 * `insertLedgerEntry`, porque quem ganhou por engano e já gastou precisa poder ficar devendo.
 */
export async function spendCurrency(db: Database, input: SpendInput): Promise<SpendResult> {
  return db.transaction((tx) => spendCurrencyTx(tx, input));
}

/**
 * Extrato geral da guilda (TASK-099): todos os lançamentos de todas as pessoas, uma consulta por página.
 *
 * O evento de um lançamento sai da **origem** (`eventIdOfEntry`, uma regra só):
 * - `event`: a própria origem;
 * - `loot_split`: o evento da leva;
 * - `withdrawal`: o evento da leva, se o saque veio de uma (`withdrawals.loot_split_id`); senão nenhum.
 * O estorno herda a origem do original (`reverseLedgerEntry`), então não há regra extra para ele. O filtro
 * `eventId` compara com esta mesma expressão. `reference_id` é texto: compara-se `uuid::text`, nunca se
 * converte texto para uuid (uma origem futura pode não ser uuid).
 */
const splitOfEntry = alias(lootSplits, "split_origem");
const withdrawalOfEntry = alias(withdrawals, "saque_origem");
const splitOfWithdrawal = alias(lootSplits, "split_do_saque");
const eventOfEntry = alias(events, "evento_do_lancamento");
const personOfEntry = alias(users, "pessoa");
const authorOfEntry = alias(users, "autor");
const reversalOfEntry = alias(ledgerEntries, "estorno");

const eventIdOfEntry = (): SQL =>
  sql`(case ${ledgerEntries.referenceType} when 'event' then ${ledgerEntries.referenceId} when 'loot_split' then ${splitOfEntry.eventId}::text when 'withdrawal' then ${splitOfWithdrawal.eventId}::text end)`;

export interface GuildLedgerFilters {
  userId?: string;
  kind?: readonly LedgerEntryKind[];
  /** Moeda; `"all"` é o default. Nunca há total somado entre moedas. */
  currency?: CurrencyFilter;
  /** Instante inicial, inclusivo. */
  from?: Date;
  /** Instante final, **exclusivo** (início do dia seguinte ao `to`, calculado por `guildLedgerPeriod`). */
  until?: Date;
  eventId?: string;
  /** Um lançamento só, pelo id (o original de um estorno). Combina com os outros filtros. */
  entryId?: string;
}

export interface GuildLedgerRow {
  id: string;
  person: { id: string; name: string };
  amount: bigint;
  currency: Currency;
  kind: LedgerEntryKind;
  referenceType: LedgerReferenceType | null;
  referenceId: string | null;
  event: { id: string; name: string; code: string } | null;
  reversalOf: string | null;
  reversedBy: string | null;
  memo: string | null;
  author: { id: string; name: string } | null;
  createdAt: Date;
}

export interface GuildLedgerPage {
  entries: GuildLedgerRow[];
  nextCursor: { createdAt: Date; id: string } | null;
}

/** Uma página do extrato geral, mais recente primeiro, com keyset `(created_at, id)` (mesmo de `beforeCursor`). */
export async function listGuildLedger(db: Database, filters: GuildLedgerFilters, page: LedgerPageQuery = {}): Promise<GuildLedgerPage> {
  const limit = Math.min(Math.max(page.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  const rows = await db
    .select({
      id: ledgerEntries.id,
      amount: ledgerEntries.amount,
      currency: ledgerEntries.currency,
      kind: ledgerEntries.kind,
      referenceType: ledgerEntries.referenceType,
      referenceId: ledgerEntries.referenceId,
      reversalOf: ledgerEntries.reversalOf,
      memo: ledgerEntries.memo,
      createdAt: ledgerEntries.createdAt,
      personId: personOfEntry.id,
      personName: memberNick(personOfEntry),
      authorId: authorOfEntry.id,
      authorName: memberNick(authorOfEntry),
      eventId: eventOfEntry.id,
      eventName: eventOfEntry.name,
      eventCode: eventOfEntry.code,
      reversedBy: reversalOfEntry.id,
    })
    .from(ledgerEntries)
    .leftJoin(splitOfEntry, and(eq(ledgerEntries.referenceType, "loot_split"), sql`${splitOfEntry.id}::text = ${ledgerEntries.referenceId}`))
    .leftJoin(withdrawalOfEntry, and(eq(ledgerEntries.referenceType, "withdrawal"), sql`${withdrawalOfEntry.id}::text = ${ledgerEntries.referenceId}`))
    .leftJoin(splitOfWithdrawal, eq(splitOfWithdrawal.id, withdrawalOfEntry.lootSplitId))
    .leftJoin(eventOfEntry, sql`${eventOfEntry.id}::text = ${eventIdOfEntry()}`)
    .innerJoin(personOfEntry, eq(personOfEntry.id, ledgerEntries.userId))
    .leftJoin(authorOfEntry, eq(authorOfEntry.id, ledgerEntries.createdBy))
    .leftJoin(reversalOfEntry, eq(reversalOfEntry.reversalOf, ledgerEntries.id))
    .where(
      and(
        filters.userId ? eq(ledgerEntries.userId, filters.userId) : undefined,
        filters.kind && filters.kind.length > 0 ? inArray(ledgerEntries.kind, [...filters.kind]) : undefined,
        currencyWhere(filters.currency ?? "all"),
        filters.from ? gte(ledgerEntries.createdAt, filters.from) : undefined,
        filters.until ? lt(ledgerEntries.createdAt, filters.until) : undefined,
        filters.eventId ? sql`${eventIdOfEntry()} = ${filters.eventId}` : undefined,
        filters.entryId ? eq(ledgerEntries.id, filters.entryId) : undefined,
        page.cursor ? beforeCursor(page.cursor.id) : undefined,
      ),
    )
    .orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const entries: GuildLedgerRow[] = rows.slice(0, limit).map((row) => ({
    id: row.id,
    person: { id: row.personId, name: row.personName ?? "sem nome" },
    amount: row.amount,
    currency: row.currency,
    kind: row.kind,
    referenceType: row.referenceType,
    referenceId: row.referenceId,
    event: row.eventId ? { id: row.eventId, name: row.eventName ?? "", code: row.eventCode ?? "" } : null,
    reversalOf: row.reversalOf,
    reversedBy: row.reversedBy,
    memo: row.memo,
    author: row.authorId ? { id: row.authorId, name: row.authorName ?? "sem nome" } : null,
    createdAt: row.createdAt,
  }));
  const last = entries.at(-1);
  return { entries, nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null };
}

/**
 * Todas as páginas do extrato geral, em lotes, pelo mesmo `listGuildLedger`. Quem consome decide quando
 * parar (`break` ou `return()` encerram a leitura: a próxima página nem é consultada).
 */
export async function* streamGuildLedger(db: Database, filters: GuildLedgerFilters, batchSize = MAX_PAGE): AsyncGenerator<GuildLedgerRow[]> {
  let cursor: { createdAt: Date; id: string } | null = null;
  do {
    const page: GuildLedgerPage = await listGuildLedger(db, filters, { limit: batchSize, cursor });
    if (page.entries.length > 0) yield page.entries;
    cursor = page.nextCursor;
  } while (cursor);
}
