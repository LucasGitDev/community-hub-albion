import { NO_ENTRY_FEE, type EventSignupStatus } from "@albion-hub/shared";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { EventTx } from "./events-repo.js";
import { reverseLedgerEntry } from "./ledger-repo.js";
import { eventSignups, ledgerEntries } from "./schema.js";

/**
 * Devolução da taxa de entrada (TASK-058, F6-13/F6-14).
 *
 * Devolver **é estornar**: um lançamento novo `reversal` apontando para a cobrança original. Nada aqui
 * toca no lançamento que foi cobrado — as triggers append-only recusariam de qualquer jeito, e é assim
 * que o extrato do membro continua mostrando que ele pagou **e** que foi devolvido, em duas linhas.
 *
 * Tudo roda na transação de quem chama: a devolução e a mudança de estado que a causou (sair do evento,
 * cancelar o evento) são a mesma coisa acontecendo, e meia delas não pode sobreviver a um erro.
 */

/**
 * Estorna a cobrança de uma inscrição. `null` quando não havia taxa. Um lançamento já estornado devolve
 * `null` também, sem erro: o índice único parcial de `reversal_of` é quem garante um estorno só, e a
 * segunda passada (job repetido, duplo clique) tem que ser inofensiva.
 */
export async function refundEntryFee(tx: EventTx, feeEntryId: string | null, reason: string): Promise<bigint | null> {
  if (!feeEntryId) return null;
  const result = await reverseLedgerEntry(tx, feeEntryId, { reason });
  // O estorno é o crédito: `entry.amount` já é positivo (o inverso do débito que foi cobrado).
  return result.ok ? result.entry.amount : null;
}

/** Um estorno gravado em lote: quem recebeu de volta e quanto. Quem publica o lote usa isto, não o memo. */
export interface EntryFeeRefund {
  userId: string;
  amount: bigint;
}

/**
 * Estorna a taxa de quem está nos estados pedidos de um evento. Hoje só o início usa (devolve a quem ficou na
 * espera, F6-42, ver `applyEventTransition`). O cancelamento usa `refundAllEventEntryFees`, que cobre também
 * quem foi tirado (F6-14). Devolve o total devolvido, a
 * quantas pessoas e cada estorno gravado, para quem chamou publicar o lote sem uma segunda leitura.
 */
export async function refundEventEntryFees(
  tx: EventTx,
  eventId: string,
  statuses: readonly EventSignupStatus[],
  reason: string,
): Promise<{ total: bigint; people: number; refunds: EntryFeeRefund[] }> {
  const rows = await tx
    .select({ userId: eventSignups.userId, feeEntryId: eventSignups.feeEntryId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), inArray(eventSignups.status, [...statuses]), isNotNull(eventSignups.feeEntryId)));
  let total = NO_ENTRY_FEE;
  const refunds: EntryFeeRefund[] = [];
  for (const row of rows) {
    const refunded = await refundEntryFee(tx, row.feeEntryId, reason);
    if (refunded === null) continue;
    total += refunded;
    refunds.push({ userId: row.userId, amount: refunded });
  }
  return { total, people: refunds.length, refunds };
}

/**
 * Estorna a taxa de **todas** as inscrições do evento que ainda têm cobrança aberta, inclusive as canceladas
 * (TASK-093, F6-14): quem foi tirado com o evento em andamento também recebe de volta quando o evento é
 * cancelado. Usado só pelo cancelamento; o início devolve só à espera (`refundEventEntryFees`).
 *
 * Uma cobrança pode estar em várias linhas (troca de role e readição copiam o `fee_entry_id`), então a
 * deduplicação é feita **antes** do estorno: uma linha por lançamento, e um estorno por lançamento que
 * ainda não tem `reversal_of`. Não depende do erro do índice único para ser correto (ele continua como
 * rede de segurança). A lista devolvida tem **uma entrada por pessoa**, com o total dela.
 */
export async function refundAllEventEntryFees(tx: EventTx, eventId: string, reason: string): Promise<{ total: bigint; people: number; refunds: EntryFeeRefund[] }> {
  const rows = await tx
    .select({ userId: eventSignups.userId, feeEntryId: eventSignups.feeEntryId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), isNotNull(eventSignups.feeEntryId)));
  const ownerOf = new Map<string, string>();
  for (const row of rows) if (row.feeEntryId && !ownerOf.has(row.feeEntryId)) ownerOf.set(row.feeEntryId, row.userId);
  const entryIds = [...ownerOf.keys()];
  if (entryIds.length === 0) return { total: NO_ENTRY_FEE, people: 0, refunds: [] };

  const reversed = await tx.select({ reversalOf: ledgerEntries.reversalOf }).from(ledgerEntries).where(inArray(ledgerEntries.reversalOf, entryIds));
  const alreadyReversed = new Set(reversed.map((r) => r.reversalOf));

  const byUser = new Map<string, bigint>();
  let total = NO_ENTRY_FEE;
  for (const [entryId, userId] of ownerOf) {
    if (alreadyReversed.has(entryId)) continue;
    const refunded = await refundEntryFee(tx, entryId, reason);
    if (refunded === null) continue;
    total += refunded;
    byUser.set(userId, (byUser.get(userId) ?? NO_ENTRY_FEE) + refunded);
  }
  const refunds = [...byUser].map(([userId, amount]) => ({ userId, amount }));
  return { total, people: refunds.length, refunds };
}
