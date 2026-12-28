import { z } from "zod";
import { CURRENCIES, type Currency } from "./currency.js";
import { firstIssue } from "./event-templates.js";
import { decodeLedgerCursor, encodeLedgerCursor, LEDGER_ENTRY_KINDS, type LedgerAuthorDto, type LedgerEntryKind, type LedgerReferenceType } from "./ledger.js";

/**
 * Extrato geral da guilda (TASK-099): todos os lançamentos de todas as pessoas, num lugar só. Mesma
 * fonte que `/api/admin/members/:id/ledger`, sem o recorte de pessoa.
 *
 * Período: `from` e `to` são **dias** (`AAAA-MM-DD`) no fuso de Brasília, os dois inclusivos. O servidor
 * converte para instantes: `[início de from, início do dia seguinte a to)`. A conversão usa o próprio fuso
 * (com o offset do dia, não um -03:00 fixo), então a virada do dia cai na meia-noite de Brasília.
 */

export const GUILD_LEDGER_PAGE_MAX = 200;
export const GUILD_LEDGER_PAGE_DEFAULT = 50;
export const GUILD_LEDGER_TIME_ZONE = "America/Sao_Paulo";

/** Filtro de moeda do extrato geral: uma moeda, ou as duas juntas na ordem cronológica. */
export const GUILD_LEDGER_CURRENCY_FILTERS = ["all", ...CURRENCIES] as const;
export type GuildLedgerCurrencyFilter = (typeof GUILD_LEDGER_CURRENCY_FILTERS)[number];

/** Uma linha do extrato geral. Prata e Buffunfa vêm na mesma lista, cada uma com a sua moeda. */
export interface GuildLedgerEntryDto {
  id: string;
  /** Quem é dono do saldo afetado. */
  person: { id: string; name: string };
  /** Valor inteiro em string (Q20): positivo credita, negativo debita. */
  amount: string;
  currency: Currency;
  kind: LedgerEntryKind;
  /** Origem do lançamento (`reference_type` / `reference_id`); null quando não tem origem. */
  referenceType: LedgerReferenceType | null;
  referenceId: string | null;
  /** Evento ao qual o lançamento pertence, pela regra de `ledger-repo` (null quando não há evento). */
  event: { id: string; name: string; code: string } | null;
  /** Id do lançamento que este estorna; null quando não é estorno. */
  reversalOf: string | null;
  /** Id do estorno que desfez este lançamento; null quando não foi estornado. */
  reversedBy: string | null;
  memo: string | null;
  /** Quem lançou; null para job e para o namespace de manutenção. */
  author: LedgerAuthorDto | null;
  /** ISO 8601 em UTC. */
  createdAt: string;
}

export interface GuildLedgerPageDto {
  entries: GuildLedgerEntryDto[];
  /** Cursor da próxima página (`?cursor=`); null quando o extrato acabou. */
  nextCursor: string | null;
}

/** Query já validada. `from`/`to` continuam dias; `cursor` já decodificado. */
export interface GuildLedgerQuery {
  userId?: string;
  kind?: LedgerEntryKind[];
  currency: GuildLedgerCurrencyFilter;
  from?: string;
  to?: string;
  eventId?: string;
  /** Um lançamento só (o original de um estorno, aberto pelo link). Combina com os outros filtros. */
  entryId?: string;
  cursor?: { createdAt: Date; id: string };
  limit: number;
}

const KNOWN_KEYS = ["userId", "kind", "currency", "from", "to", "eventId", "entryId", "cursor", "limit"] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Dia do calendário que existe de fato (rejeita `2026-02-30`). */
export function isCalendarDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const wallClock = new Intl.DateTimeFormat("en-US", {
  timeZone: GUILD_LEDGER_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Offset de Brasília (em ms, negativo) no instante dado, lido do próprio fuso. */
function brasiliaOffsetMs(epochMs: number): number {
  const whole = Math.floor(epochMs / 1000) * 1000;
  const parts = Object.fromEntries(wallClock.formatToParts(new Date(whole)).map(({ type, value }) => [type, value]));
  const wallAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return wallAsUtc - whole;
}

/** Instante da meia-noite de `day` (AAAA-MM-DD) no horário de Brasília. */
export function brasiliaDayStart(day: string): Date {
  const asUtc = Date.parse(`${day}T00:00:00Z`);
  return new Date(asUtc - brasiliaOffsetMs(asUtc));
}

/** Dia seguinte, em calendário puro (a aritmética de dia não depende de fuso). */
const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Intervalo de instantes do período: `from` inclusivo, `until` exclusivo. Sem `from`/`to`, o lado fica
 * `undefined` (sem limite daquele lado).
 */
export function guildLedgerPeriod(query: { from?: string; to?: string }): { from?: Date; until?: Date } {
  return {
    from: query.from ? brasiliaDayStart(query.from) : undefined,
    until: query.to ? brasiliaDayStart(nextDay(query.to)) : undefined,
  };
}

/** UUID aceito em qualquer caixa e normalizado para minúsculas: o evento é comparado como texto no banco. */
const uuidField = (label: string) =>
  z
    .string({ error: `${label} inválido.` })
    .regex(UUID, `${label} inválido.`)
    .transform((value) => value.toLowerCase());
const dayField = (label: string) => z.string().refine(isCalendarDay, `${label} precisa ser uma data válida no formato AAAA-MM-DD.`);
const kindItem = z.enum(LEDGER_ENTRY_KINDS, {
  error: `Tipo de lançamento inválido: use ${LEDGER_ENTRY_KINDS.join(", ")}.`,
});

const guildLedgerQuerySchema = z
  .object({
    userId: uuidField("Pessoa").optional(),
    kind: z.array(kindItem, { error: "Tipo de lançamento inválido." }).nonempty({ error: "Tipo de lançamento inválido." }).optional(),
    currency: z
      .enum(GUILD_LEDGER_CURRENCY_FILTERS, { error: `Moeda inválida: use ${GUILD_LEDGER_CURRENCY_FILTERS.join(", ")}.` })
      .default("all"),
    from: dayField("Data inicial").optional(),
    to: dayField("Data final").optional(),
    eventId: uuidField("Evento").optional(),
    entryId: uuidField("Lançamento").optional(),
    cursor: z.string({ error: "Cursor do extrato inválido." }).optional(),
    limit: z
      .number({ error: `O limite do extrato vai de 1 a ${GUILD_LEDGER_PAGE_MAX}.` })
      .int({ error: `O limite do extrato vai de 1 a ${GUILD_LEDGER_PAGE_MAX}.` })
      .min(1, { error: `O limite do extrato vai de 1 a ${GUILD_LEDGER_PAGE_MAX}.` })
      .max(GUILD_LEDGER_PAGE_MAX, { error: `O limite do extrato vai de 1 a ${GUILD_LEDGER_PAGE_MAX}.` })
      .optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { error: "A data inicial é depois da data final.", path: ["to"] });

/**
 * Query string do extrato geral → filtros validados. Valor inválido **e parâmetro desconhecido** viram erro
 * (400 em português): um `?evento=` com erro de digitação não pode devolver o extrato inteiro em silêncio.
 * Parâmetro repetido (`kind=a&kind=b`) vira lista; `kind` aceita um ou vários tipos.
 */
export function parseGuildLedgerQuery(query: Record<string, unknown>): { ok: true; query: GuildLedgerQuery } | { ok: false; error: string } {
  const unknown = Object.keys(query).find((key) => !(KNOWN_KEYS as readonly string[]).includes(key));
  if (unknown !== undefined) return { ok: false, error: `Filtro desconhecido: "${unknown}".` };

  const rawKind = query.kind;
  const kind = rawKind === undefined ? undefined : Array.isArray(rawKind) ? rawKind : [rawKind];
  const rawLimit = query.limit;
  const limit = typeof rawLimit === "string" && /^\d+$/.test(rawLimit) ? Number(rawLimit) : rawLimit;

  const parsed = guildLedgerQuerySchema.safeParse({ ...query, kind, limit });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };

  const data = parsed.data;
  let cursor: { createdAt: Date; id: string } | undefined;
  if (data.cursor !== undefined) {
    const decoded = decodeLedgerCursor(data.cursor);
    if (!decoded || !UUID.test(decoded.id)) return { ok: false, error: "Cursor do extrato inválido." };
    cursor = decoded;
  }
  return {
    ok: true,
    query: {
      userId: data.userId,
      kind: data.kind,
      currency: data.currency,
      from: data.from,
      to: data.to,
      eventId: data.eventId,
      entryId: data.entryId,
      cursor,
      limit: data.limit ?? GUILD_LEDGER_PAGE_DEFAULT,
    },
  };
}

/** Cursor de página do extrato geral, para a query string. */
export const encodeGuildLedgerCursor = (cursor: { createdAt: Date; id: string }): string => encodeLedgerCursor({ createdAt: cursor.createdAt.toISOString(), id: cursor.id });
