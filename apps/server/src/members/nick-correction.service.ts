import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { clearNickSyncFailure, correctGameNick, findDiscordIdByUserId, getBanStatus, getNickStatus, latestNickRequestId, recordNickSyncFailure, type DbHandle } from "@albion-hub/db";
import { NICK_SYNC_ACTION_LABELS, nickSyncOutcomeText, type AlbionLookupResult, type NickSyncReason } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { NICK_CORRECTION_SYNC, type NickCorrectionSync } from "./nick-correction-sync.token.js";

/** Motivo de auditoria que o Discord grava quando a grafia é corrigida por esta conferência. */
const CORRECTION_AUDIT_REASON = "Grafia do nick corrigida pela conferência no Albion";

export interface NickCorrectionOutcome {
  /** Nick vigente depois da conferência (null = nunca teve nick). */
  gameNick: string | null;
  changed: boolean;
}

/**
 * Correção da grafia de quem já está cadastrado (TASK-118, item 5). Um único caminho para a aprovação de hoje, o recheck
 * do admin e a passada diária: só troca quando a consulta achou o jogador e o nick guardado é o mesmo sem caixa.
 *
 * Ordem: grava no banco; depois de commitar, publica na timeline e aplica o apelido no Discord (banido fica de fora).
 * Recusa do Discord vira pendência em `nick_sync_failures` quando há um pedido para ligar (o banco exige um). Nunca lança:
 * a conferência é ajuda e não pode derrubar quem chamou.
 */
@Injectable()
export class NickCorrectionService {
  private readonly logger = new Logger("NickCorrection");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Optional() @Inject(NICK_CORRECTION_SYNC) private readonly sync: NickCorrectionSync | null = null,
  ) {}

  /**
   * `actorUserId`: quem pediu a conferência (membro ou staff); null = automático (passada diária, manutenção).
   */
  async correct(userId: string, result: AlbionLookupResult | null, actorUserId: string | null): Promise<NickCorrectionOutcome> {
    try {
      if (!result || result.status !== "found") return { gameNick: (await getNickStatus(this.handle.db, userId)).gameNick, changed: false };
      const fix = await correctGameNick(this.handle.db, userId, result.name);
      if (!fix) return { gameNick: null, changed: false };
      if (!fix.changed || !fix.before || !fix.after) return { gameNick: fix.after, changed: false };
      await this.publish(userId, actorUserId, fix.before, fix.after);
      await this.syncDiscord(userId, actorUserId);
      return { gameNick: fix.after, changed: true };
    } catch (error) {
      this.logger.warn(`Conferência do nick de ${userId} não concluída: ${error instanceof Error ? error.message : String(error)}`);
      return { gameNick: null, changed: false };
    }
  }

  private publish(userId: string, actorUserId: string | null, before: string, after: string): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId, userId]);
      return {
        action: "account.nick_corrected",
        summary: `Grafia do nick corrigida: ${before} → ${after}`,
        actor: people.actor(actorUserId),
        target: people.target(userId),
        details: [
          { name: "Nick anterior", value: before },
          { name: "Nick novo", value: after },
        ],
      };
    });
  }

  /** Apelido no Discord, na fila da pessoa. Banido não é tocado. Falha vira pendência (com pedido) e linha na timeline. */
  private async syncDiscord(userId: string, actorUserId: string | null): Promise<void> {
    if (!this.sync) return;
    try {
      const discordId = await findDiscordIdByUserId(this.handle.db, userId);
      if (!discordId) return;
      if ((await getBanStatus(this.handle.db, userId)) !== null) return;
      const sync = this.sync;
      await sync.exclusive(userId, async () => {
        const attempt = await sync.attempt({ userId, discordId, action: "nickname", auditReason: CORRECTION_AUDIT_REASON });
        if (attempt.kind === "failed") {
          const requestId = await latestNickRequestId(this.handle.db, userId);
          if (requestId) await recordNickSyncFailure(this.handle.db, { userId, action: "nickname", requestId, reason: attempt.reason });
          else this.logger.warn(`Apelido de ${userId} não corrigido no Discord e sem pedido para registrar a pendência (${attempt.reason})`);
          await this.publishFailure(userId, actorUserId, attempt.reason);
        } else if (attempt.kind === "applied" || attempt.kind === "skipped") {
          await clearNickSyncFailure(this.handle.db, { userId, action: "nickname" });
        }
      });
    } catch (error) {
      this.logger.warn(`Apelido de ${userId} não corrigido no Discord: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private publishFailure(userId: string, actorUserId: string | null, reason: NickSyncReason): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId, userId]);
      return {
        action: "account.nick_sync_failed",
        summary: `Não aplicado no Discord: ${people.target(userId).name}`,
        actor: people.actor(actorUserId),
        target: people.target(userId),
        details: [{ name: NICK_SYNC_ACTION_LABELS.nickname, value: nickSyncOutcomeText(reason) }],
      };
    });
  }
}
