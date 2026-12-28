import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { NickSyncAction, NickSyncReason } from "@albion-hub/shared";
import type { Database } from "./client.js";
import { nickSyncFailures, users } from "./schema.js";

/**
 * Falha em aberto de apelido e cargo Membro (TASK-106). Uma linha por (pessoa, ação): é a lista do que ainda falta
 * aplicar no Discord, não um histórico. Quem decide quando gravar ou apagar é o serviço do bot; aqui só se escreve.
 */

export interface NickSyncFailureRow {
  userId: string;
  requestId: string;
  action: NickSyncAction;
  reason: NickSyncReason;
  attempts: number;
  lastAttemptAt: Date;
  createdAt: Date;
}

/** Falha de uma aprovação: cria ou substitui a linha, e a tentativa volta a contar do 1. */
export async function recordNickSyncFailure(db: Database, input: { userId: string; action: NickSyncAction; requestId: string; reason: NickSyncReason }): Promise<void> {
  await db
    .insert(nickSyncFailures)
    .values({ userId: input.userId, action: input.action, requestId: input.requestId, reason: input.reason, attempts: 1 })
    .onConflictDoUpdate({
      target: [nickSyncFailures.userId, nickSyncFailures.action],
      set: { requestId: input.requestId, reason: input.reason, attempts: 1, lastAttemptAt: sql`now()` },
    });
}

/** Nova tentativa que falhou de novo: soma uma tentativa e atualiza o motivo. Sem linha, não faz nada. */
export async function bumpNickSyncFailure(db: Database, input: { userId: string; action: NickSyncAction; reason: NickSyncReason }): Promise<void> {
  await db
    .update(nickSyncFailures)
    .set({ reason: input.reason, attempts: sql`${nickSyncFailures.attempts} + 1`, lastAttemptAt: sql`now()` })
    .where(and(eq(nickSyncFailures.userId, input.userId), eq(nickSyncFailures.action, input.action)));
}

/** Deu certo (ou não há mais o que aplicar): apaga a linha da ação. */
export async function clearNickSyncFailure(db: Database, input: { userId: string; action: NickSyncAction }): Promise<void> {
  await db.delete(nickSyncFailures).where(and(eq(nickSyncFailures.userId, input.userId), eq(nickSyncFailures.action, input.action)));
}

/** Falhas de uma pessoa, sem olhar banimento (quem chama decide). Ordem fixa: apelido antes do cargo. */
export async function listNickSyncFailuresOfUser(db: Database, userId: string): Promise<NickSyncFailureRow[]> {
  return db
    .select({
      userId: nickSyncFailures.userId,
      requestId: nickSyncFailures.requestId,
      action: nickSyncFailures.action,
      reason: nickSyncFailures.reason,
      attempts: nickSyncFailures.attempts,
      lastAttemptAt: nickSyncFailures.lastAttemptAt,
      createdAt: nickSyncFailures.createdAt,
    })
    .from(nickSyncFailures)
    .where(eq(nickSyncFailures.userId, userId))
    .orderBy(asc(nickSyncFailures.action));
}

/**
 * Falhas em aberto com o nick vigente e o nome de quem está na lista. Sem filtro, é a fila da staff: banido não aparece
 * (o cargo Membro não é dado a banido, então a pendência dele some daqui sem ser apagada; volta se o banimento acabar).
 * Com `userId`, é a leitura de uma pessoa, e `includeBanned` fica a cargo de quem chama.
 */
export async function listNickSyncFailures(
  db: Database,
  input: { userId?: string; includeBanned?: boolean } = {},
): Promise<(NickSyncFailureRow & { displayName: string | null; discordUsername: string; gameNick: string | null })[]> {
  const conditions = [];
  if (input.userId) conditions.push(eq(nickSyncFailures.userId, input.userId));
  if (!input.includeBanned) conditions.push(isNull(users.bannedAt));
  return db
    .select({
      userId: nickSyncFailures.userId,
      requestId: nickSyncFailures.requestId,
      action: nickSyncFailures.action,
      reason: nickSyncFailures.reason,
      attempts: nickSyncFailures.attempts,
      lastAttemptAt: nickSyncFailures.lastAttemptAt,
      createdAt: nickSyncFailures.createdAt,
      displayName: users.displayName,
      discordUsername: users.discordUsername,
      gameNick: users.gameNick,
    })
    .from(nickSyncFailures)
    .innerJoin(users, eq(users.id, nickSyncFailures.userId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(nickSyncFailures.createdAt), asc(nickSyncFailures.action));
}
