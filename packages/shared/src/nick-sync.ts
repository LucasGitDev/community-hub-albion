/**
 * Falha em aberto ao aplicar uma aprovação de nick no Discord (TASK-106). O banco guarda o código; a tela e a
 * timeline leem o texto daqui, então os dois lados não podem divergir. Sem nome de variável de ambiente e sem
 * mensagem crua do Discord: o texto diz o que a staff pode fazer.
 */

/** Ação que pode ficar pendente: o apelido (setNickname) e o cargo Membro (addRole). */
export const NICK_SYNC_ACTIONS = ["nickname", "member_role"] as const;
export type NickSyncAction = (typeof NICK_SYNC_ACTIONS)[number];

/** Motivo estável. Mudar um código existente exige migração de dados. */
export const NICK_SYNC_REASONS = ["bot_permission", "guild_owner", "not_in_guild", "timeout", "other"] as const;
export type NickSyncReason = (typeof NICK_SYNC_REASONS)[number];

export const NICK_SYNC_ACTION_LABELS: Record<NickSyncAction, string> = {
  nickname: "Apelido",
  member_role: "Cargo Membro",
};

export const NICK_SYNC_REASON_MESSAGES: Record<NickSyncReason, string> = {
  bot_permission: "O Discord recusou: o bot não tem permissão, ou o cargo dele está abaixo do cargo Membro ou do membro. Confira Gerenciar Apelidos e Gerenciar Cargos.",
  guild_owner: "A pessoa é dona do servidor: o Discord não deixa o bot mudar o apelido dela. Mude à mão no Discord e clique em Tentar de novo.",
  not_in_guild: "A pessoa não está mais no servidor do Discord.",
  timeout: "O Discord demorou para responder. Tente de novo.",
  other: "O Discord recusou por outro motivo. Tente de novo.",
};

/** Mensagem pronta do motivo, em português. */
export function nickSyncReasonMessage(reason: NickSyncReason): string {
  return NICK_SYNC_REASON_MESSAGES[reason];
}

/** Uma ação pendente de uma pessoa, como a API devolve. `attempts` conta a partir da última aprovação. */
export interface NickSyncFailureItem {
  action: NickSyncAction;
  reason: NickSyncReason;
  reasonMessage: string;
  attempts: number;
  lastAttemptAt: string;
}

/** Pessoa com pelo menos uma ação pendente. `gameNick` é o nick vigente, o que a nova tentativa aplica. */
export interface NickSyncFailurePerson {
  userId: string;
  displayName: string | null;
  discordUsername: string;
  gameNick: string | null;
  items: NickSyncFailureItem[];
}

/** Resultado de uma ação numa nova tentativa. `applied`: aplicado. `banned`: não dado por banimento. `skipped`: nada a aplicar. */
export type NickSyncOutcome = "applied" | "banned" | "skipped" | NickSyncReason;

export interface NickSyncRetryResult {
  action: NickSyncAction;
  outcome: NickSyncOutcome;
}

/** Fecha o texto com um ponto só: tira pontuação final repetida (ou "!", "?", "…") e põe um ponto. */
export function nickSyncSentence(text: string): string {
  return `${text.trim().replace(/[.!?…\s]+$/u, "")}.`;
}

/**
 * Fragmento do resultado de uma ação, sem ponto final, para a timeline (`Nome: fragmento`). Motivo usa a mensagem sem o
 * ponto final, para não terminar a linha com dois pontos seguidos.
 */
export function nickSyncOutcomeText(outcome: NickSyncOutcome): string {
  if (outcome === "applied") return "aplicado";
  if (outcome === "banned") return "não dado porque a conta está banida";
  if (outcome === "skipped") return "nada a aplicar";
  return nickSyncReasonMessage(outcome).replace(/\.$/, "");
}

/** Frase de uma ação que não foi aplicada: "Cargo Membro não aplicado. <motivo>." Usada na fila e no anúncio. */
export function nickSyncPendingText(items: { action: NickSyncAction; reasonMessage: string }[]): string {
  return items.map((i) => `${NICK_SYNC_ACTION_LABELS[i.action]} não aplicado. ${nickSyncSentence(i.reasonMessage)}`).join(" ");
}

/** Uma frase por ação do resultado da nova tentativa, pronta para a tela e para o toast. */
export function nickSyncResultSentence(result: NickSyncRetryResult): string {
  const label = NICK_SYNC_ACTION_LABELS[result.action];
  if (result.outcome === "applied") return `${label} aplicado.`;
  if (result.outcome === "banned") return `${label} não dado porque a conta está banida.`;
  if (result.outcome === "skipped") return `${label} sem nada a aplicar.`;
  return nickSyncPendingText([{ action: result.action, reasonMessage: nickSyncReasonMessage(result.outcome) }]);
}

/** Resultado inteiro da nova tentativa: uma frase por ação, separadas por espaço. */
export function nickSyncResultsText(results: NickSyncRetryResult[]): string {
  return results.map(nickSyncResultSentence).join(" ");
}
