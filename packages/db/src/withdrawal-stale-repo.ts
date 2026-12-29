import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import type { Database } from "./client.js";
import { withdrawals } from "./schema.js";

/**
 * Saques parados (TASK-109). A reserva do aviso é um UPDATE condicional: `stale_alert_at is null` no WHERE
 * faz uma passada ganhar a linha e a outra (outra instância, ou a passada seguinte antes do envio) não
 * casar. Por isso reinício e duas instâncias não repetem o aviso.
 */

export interface StaleWithdrawal {
  id: string;
  userId: string;
  amount: bigint;
  createdAt: Date;
}

/**
 * Marca como avisados os saques `pending` criados antes de `olderThan` que ainda não foram avisados, e
 * devolve os que esta chamada marcou. Quem chama envia o aviso e, se o envio falhar, chama
 * `releaseStaleWithdrawalAlerts` com os ids.
 */
export async function claimStaleWithdrawals(db: Database, input: { olderThan: Date; now: Date }): Promise<StaleWithdrawal[]> {
  return db
    .update(withdrawals)
    .set({ staleAlertAt: input.now })
    .where(and(eq(withdrawals.status, "pending"), lt(withdrawals.createdAt, input.olderThan), isNull(withdrawals.staleAlertAt)))
    .returning({ id: withdrawals.id, userId: withdrawals.userId, amount: withdrawals.amount, createdAt: withdrawals.createdAt });
}

/** Desfaz a marca dos saques cujo aviso não saiu, para a próxima passada tentar de novo. */
export async function releaseStaleWithdrawalAlerts(db: Database, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(withdrawals)
    .set({ staleAlertAt: null })
    .where(and(inArray(withdrawals.id, [...ids]), eq(withdrawals.status, "pending")));
}
