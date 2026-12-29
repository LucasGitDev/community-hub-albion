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

/** Frase do resultado de uma ação, em português, para a timeline, a tela e o aviso. Nunca diz "aplicado" por engano. */
export function nickSyncOutcomeText(outcome: NickSyncOutcome): string {
  if (outcome === "applied") return "aplicado";
  if (outcome === "banned") return "não dado: conta banida";
  if (outcome === "skipped") return "nada a aplicar";
  return nickSyncReasonMessage(outcome);
}
