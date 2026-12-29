import type { NickSyncFailurePerson, NickSyncRetryResult } from "@albion-hub/shared";

/**
 * Porta da nova tentativa de apelido e cargo Membro (TASK-106). O serviço real mora no BotModule, que só sobe com o bot
 * ligado. A rota da staff injeta este token como **opcional**: sem bot ela responde 503 em vez de achar que não há
 * nada a tentar. A fiação com o bot ligado é travada em auth/auth-bot-wiring.test.ts.
 */
/** `results`: o que aconteceu com cada ação nesta passada (aplicado, banido no meio, nada a aplicar ou o motivo). */
export type NickSyncRetryOutcome = { ok: true; person: NickSyncFailurePerson | null; results: NickSyncRetryResult[] } | { ok: false; reason: "not_found" | "banned" };

export interface NickSyncRetrier {
  retry(userId: string, actorId: string): Promise<NickSyncRetryOutcome>;
}

export const NICK_SYNC_RETRIER = Symbol("NICK_SYNC_RETRIER");
