import { nickSyncReasonMessage, type NickSyncAction, type NickSyncFailurePerson, type NickSyncReason } from "@albion-hub/shared";

/** Linha de falha como o banco devolve, com o nome e o nick vigente da pessoa. */
export interface NickSyncFailureViewRow {
  userId: string;
  action: NickSyncAction;
  reason: NickSyncReason;
  attempts: number;
  lastAttemptAt: Date;
  displayName: string | null;
  discordUsername: string;
  gameNick: string | null;
}

/**
 * Agrupa as linhas por pessoa, na ordem em que a primeira linha de cada uma aparece. Dentro da pessoa, apelido vem
 * antes do cargo, porque é a ordem em que o serviço aplica e a ordem em que a tela lê.
 */
export function toNickSyncPersons(rows: readonly NickSyncFailureViewRow[]): NickSyncFailurePerson[] {
  const byUser = new Map<string, NickSyncFailurePerson>();
  for (const row of rows) {
    let person = byUser.get(row.userId);
    if (!person) {
      person = { userId: row.userId, displayName: row.displayName, discordUsername: row.discordUsername, gameNick: row.gameNick, items: [] };
      byUser.set(row.userId, person);
    }
    person.items.push({ action: row.action, reason: row.reason, reasonMessage: nickSyncReasonMessage(row.reason), attempts: row.attempts, lastAttemptAt: row.lastAttemptAt.toISOString() });
  }
  for (const person of byUser.values()) person.items.sort((a, b) => (a.action === b.action ? 0 : a.action === "nickname" ? -1 : 1));
  return [...byUser.values()];
}
