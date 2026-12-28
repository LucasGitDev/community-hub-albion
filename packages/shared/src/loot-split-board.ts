import { z } from "zod";
import { firstIssue } from "./event-templates.js";
import { isCalendarDay } from "./guild-ledger.js";
import { decodeLedgerCursor, encodeLedgerCursor } from "./ledger.js";
import { groupTotals, isPaidInGame, recipientsOf } from "./loot-split-payments.js";
import type { LootSplitDto } from "./loot-split.js";

/**
 * Página de levas (TASK-103): o que falta fechar e o histórico de todas as levas confirmadas, para achar
 * qualquer divisão sem procurar o evento. Só leitura: nada daqui escreve no ledger.
 *
 * **Filtros** (os mesmos nas duas rotas; quem não se aplica a uma delas devolve vazio, não erro):
 * - `eventId`: um evento.
 * - `userId`: quem **recebeu** (participação ou taxa do caller). Falta fechar não tem ninguém que tenha
 *   recebido, então com pessoa a fila vem vazia.
 * - `from` / `to`: dias `AAAA-MM-DD` no fuso de Brasília, inclusivos, pelas mesmas bordas do extrato
 *   (`guildLedgerPeriod`). Nas levas vale a data de confirmação; na fila, a de finalização do evento (é
 *   a data que a fila tem e que faz o evento estar ali).
 * - `situation`: `all` (padrão), `pending` (só a fila), `confirmed`, `paid_undone` e `reversed` (só as
 *   levas, cada uma em um só balde: estornada ganha de pago desfeito).
 */

/** Tamanho de página das levas confirmadas (mesmos limites do extrato geral). */
export const LOOT_SPLIT_BOARD_PAGE_MAX = 200;
export const LOOT_SPLIT_BOARD_PAGE_DEFAULT = 50;

export const LOOT_SPLIT_BOARD_SITUATIONS = ["all", "pending", "confirmed", "paid_undone", "reversed"] as const;
export type LootSplitBoardSituation = (typeof LOOT_SPLIT_BOARD_SITUATIONS)[number];

/** Situação de uma leva confirmada: o balde em que ela cai (um só). */
export type LootSplitBoardLevelSituation = "confirmed" | "paid_undone" | "reversed";

export interface LootSplitBoardQuery {
  eventId?: string;
  userId?: string;
  from?: string;
  to?: string;
  situation: LootSplitBoardSituation;
  /** Cursor já decodificado; só a leitura das levas usa. */
  cursor?: { createdAt: Date; id: string };
  limit: number;
}

const KNOWN_KEYS = ["eventId", "userId", "from", "to", "situation", "cursor", "limit"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidField = (message: string) =>
  z
    .string({ error: message })
    .regex(UUID, message)
    .transform((value) => value.toLowerCase());
const dayField = (message: string) => z.string({ error: message }).refine(isCalendarDay, message);

const limitMessage = `O limite vai de 1 a ${LOOT_SPLIT_BOARD_PAGE_MAX}.`;

const boardQuerySchema = z
  .object({
    eventId: uuidField("Evento inválido.").optional(),
    userId: uuidField("Pessoa inválida.").optional(),
    from: dayField("Data inicial precisa ser uma data válida no formato AAAA-MM-DD.").optional(),
    to: dayField("Data final precisa ser uma data válida no formato AAAA-MM-DD.").optional(),
    situation: z
      .enum(LOOT_SPLIT_BOARD_SITUATIONS, { error: `Situação inválida: use ${LOOT_SPLIT_BOARD_SITUATIONS.join(", ")}.` })
      .default("all"),
    cursor: z.string({ error: "Cursor inválido." }).optional(),
    limit: z
      .number({ error: limitMessage })
      .int({ error: limitMessage })
      .min(1, { error: limitMessage })
      .max(LOOT_SPLIT_BOARD_PAGE_MAX, { error: limitMessage })
      .optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { error: "A data inicial é depois da data final.", path: ["to"] });

/**
 * Query string da página de levas → filtros validados. Parâmetro desconhecido, repetido ou com valor
 * inválido é 400 em português: um `?evento=` com erro de digitação não pode devolver a lista inteira em
 * silêncio.
 */
export function parseLootSplitBoardQuery(query: Record<string, unknown>): { ok: true; query: LootSplitBoardQuery } | { ok: false; error: string } {
  const unknown = Object.keys(query).find((key) => !(KNOWN_KEYS as readonly string[]).includes(key));
  if (unknown !== undefined) return { ok: false, error: `Filtro desconhecido: "${unknown}".` };
  const repeated = Object.keys(query).find((key) => Array.isArray(query[key]));
  if (repeated !== undefined) return { ok: false, error: `Filtro repetido: "${repeated}".` };

  const rawLimit = query.limit;
  const limit = typeof rawLimit === "string" && /^\d+$/.test(rawLimit) ? Number(rawLimit) : rawLimit;
  const parsed = boardQuerySchema.safeParse({ ...query, limit });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };

  const data = parsed.data;
  let cursor: LootSplitBoardQuery["cursor"];
  if (data.cursor !== undefined) {
    const decoded = decodeLedgerCursor(data.cursor);
    if (!decoded || !UUID.test(decoded.id)) return { ok: false, error: "Cursor inválido." };
    cursor = decoded;
  }
  return {
    ok: true,
    query: {
      eventId: data.eventId,
      userId: data.userId,
      from: data.from,
      to: data.to,
      situation: data.situation,
      cursor,
      limit: data.limit ?? LOOT_SPLIT_BOARD_PAGE_DEFAULT,
    },
  };
}

/** Cursor da página de levas, para a query string. Mesmo formato do extrato: `<iso>|<uuid>`. */
export const encodeLootSplitBoardCursor = (cursor: { createdAt: Date; id: string }): string =>
  encodeLedgerCursor({ createdAt: cursor.createdAt.toISOString(), id: cursor.id });

/**
 * A fila "a fechar" responde a esta query? Só com a situação `all` ou `pending`, sem pessoa: quem está na
 * fila não recebeu nada, então não casa com um filtro de pessoa.
 */
export const pendingAppliesTo = (query: Pick<LootSplitBoardQuery, "situation" | "userId">): boolean =>
  query.userId === undefined && (query.situation === "all" || query.situation === "pending");

/** As levas confirmadas respondem a esta query? Tudo menos a situação `pending`. */
export const confirmedAppliesTo = (query: Pick<LootSplitBoardQuery, "situation">): boolean => query.situation !== "pending";

/* ----------------------------------------------------------------- resposta */

export interface LootSplitBoardTotalsDto {
  /** Gente distinta: quem tem a taxa e a participação conta uma vez. */
  people: number;
  /** Prata inteira em string (Q20). */
  silver: string;
}

export interface LootSplitBoardItemDto {
  id: string;
  eventId: string;
  eventName: string;
  eventCode: string;
  /** Posição entre as levas confirmadas do evento, pela ordem de criação: a mesma numeração da aba Acerto. */
  number: number;
  /** Data de confirmação, ISO em UTC. */
  confirmedAt: string;
  totalSilver: string;
  confirmedByNick: string | null;
  /** Quem foi marcado como pago no jogo e ainda vale (pago desfeito não conta). */
  paidInGame: LootSplitBoardTotalsDto;
  /** Quanto ficou na carteira. Zero quando a leva foi estornada. */
  inWallet: LootSplitBoardTotalsDto;
  /** Pagos no jogo desfeitos nesta leva. */
  paidUndoneCount: number;
  situation: LootSplitBoardLevelSituation;
  reversal: { byNick: string | null; at: string; reason: string } | null;
}

export interface PendingSettlementDto {
  eventId: string;
  eventName: string;
  eventCode: string;
  /** Quando o evento foi finalizado, ISO em UTC. É por ela que a fila está ordenada (mais antigo primeiro). */
  finishedAt: string;
  /** `draft`: há rascunho não confirmado. `no_split`: nenhuma leva viva confirmada e nenhum rascunho. */
  kind: "draft" | "no_split";
  /** Rascunho mais antigo do evento, quando existe. */
  draftSplitId: string | null;
}

export interface LootSplitBoardPageDto {
  splits: LootSplitBoardItemDto[];
  /** Cursor da próxima página; null quando acabou. */
  nextCursor: string | null;
}

export interface PendingSettlementsDto {
  pending: PendingSettlementDto[];
}

/**
 * O que a leva confirmada diz a quem olha, calculado com as **mesmas** funções da aba Acerto
 * (`recipientsOf`, `isPaidInGame`, `groupTotals`). Levas estornadas zeram a carteira e o pago no jogo: os
 * créditos já foram desfeitos no ledger, e a aba Acerto também não mostra os totais nesse caso.
 */
export function summarizeLootSplit(split: LootSplitDto): {
  paidInGame: LootSplitBoardTotalsDto;
  inWallet: LootSplitBoardTotalsDto;
  paidUndoneCount: number;
  situation: LootSplitBoardLevelSituation;
} {
  const recipients = recipientsOf(split);
  const reversed = split.reversal !== null;
  const paid = recipients.filter(isPaidInGame);
  const wallet = recipients.filter((r) => !isPaidInGame(r));
  const paidUndoneCount = recipients.filter((r) => r.payment !== null && r.payment.reversal !== null).length;
  const totals = (list: typeof recipients): LootSplitBoardTotalsDto => {
    const { silver, people } = groupTotals(list);
    return { people, silver: silver.toString() };
  };
  return {
    paidInGame: reversed ? totals([]) : totals(paid),
    inWallet: reversed ? totals([]) : totals(wallet),
    paidUndoneCount,
    situation: reversed ? "reversed" : paidUndoneCount > 0 ? "paid_undone" : "confirmed",
  };
}
