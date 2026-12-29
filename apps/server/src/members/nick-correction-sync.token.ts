import type { NickSyncReason } from "@albion-hub/shared";

/**
 * Porta do Discord para a correção de grafia (TASK-118, item 5). O módulo de membros não conhece o bot: quem a provê é o
 * BotModule, com o `DiscordNickSync` (mesma fila por pessoa da aprovação). Sem bot, a porta não existe e a correção só
 * grava no banco.
 */
export type NickCorrectionSyncResult = { kind: "applied" } | { kind: "banned" } | { kind: "skipped" } | { kind: "failed"; reason: NickSyncReason };

export interface NickCorrectionSync {
  /** Roda `job` depois de qualquer outro trabalho de nick da mesma pessoa. */
  exclusive<T>(userId: string, job: () => Promise<T>): Promise<T>;
  attempt(input: { userId: string; discordId: string; action: "nickname"; auditReason: string }): Promise<NickCorrectionSyncResult>;
}

export const NICK_CORRECTION_SYNC = Symbol("NICK_CORRECTION_SYNC");
