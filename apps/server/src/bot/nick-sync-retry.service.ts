import { Inject, Injectable, Logger } from "@nestjs/common";
import { bumpNickSyncFailure, clearNickSyncFailure, findDiscordIdByUserId, getBanStatus, listNickSyncFailures, listNickSyncFailuresOfUser, type DbHandle } from "@albion-hub/db";
import { NICK_SYNC_ACTION_LABELS, nickSyncOutcomeText, type NickSyncOutcome, type NickSyncRetryResult } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { toNickSyncPersons } from "../members/nick-sync-view.js";
import type { NickSyncRetrier, NickSyncRetryOutcome } from "../members/nick-sync-retrier.token.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { DiscordNickSync } from "./discord-nick-sync.js";

/** Motivo de auditoria da nova tentativa: o Discord grava quem mexeu no apelido e no cargo. */
const NICK_RETRY_AUDIT_REASON = "Nova tentativa de aplicar nick pelo painel da staff";

/**
 * Nova tentativa de apelido e cargo Membro que o Discord recusou (TASK-106). Reaplica pelo mesmo caminho da aprovação
 * (`DiscordNickSync`), sem decidir o pedido outra vez, e sempre com o nick **vigente** do banco. Cada ação pendente é
 * tentada uma vez por clique: o que deu certo sai da lista; o que falhou de novo soma uma tentativa com o motivo novo.
 */
@Injectable()
export class NickSyncRetryService implements NickSyncRetrier {
  private readonly logger = new Logger("NickSyncRetry");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DiscordNickSync) private readonly nickSync: DiscordNickSync,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {}

  async retry(userId: string, actorId: string): Promise<NickSyncRetryOutcome> {
    return this.nickSync.exclusive(userId, async () => {
      const discordId = await findDiscordIdByUserId(this.handle.db, userId);
      if (!discordId) return { ok: false, reason: "not_found" };
      // Banido não recebe cargo nem apelido por esta via: a pendência fica escondida na lista, sem ser apagada.
      if ((await getBanStatus(this.handle.db, userId)) !== null) return { ok: false, reason: "banned" };

      const pending = await listNickSyncFailuresOfUser(this.handle.db, userId);
      const results: NickSyncRetryResult[] = [];
      for (const row of pending) {
        const result = await this.nickSync.attempt({ userId, discordId, action: row.action, auditReason: NICK_RETRY_AUDIT_REASON });
        if (result.kind === "failed") {
          await bumpNickSyncFailure(this.handle.db, { userId, action: row.action, reason: result.reason });
        } else {
          // Aplicado, nada a aplicar ou banido no meio: em todos os casos a linha sai. O que muda é o que a staff é informada.
          await clearNickSyncFailure(this.handle.db, { userId, action: row.action });
        }
        results.push({ action: row.action, outcome: outcomeOf(result) });
      }
      if (results.length > 0) await this.publishRetry(actorId, userId, results);
      return { ok: true, person: await this.personOf(userId), results };
    });
  }

  /** O estado que sobrou da pessoa (null = nada mais a aplicar). Banido aqui não entra na conta: é quem chama que decide. */
  private async personOf(userId: string) {
    const rows = await listNickSyncFailures(this.handle.db, { userId, includeHidden: true });
    return toNickSyncPersons(rows)[0] ?? null;
  }

  /** Uma linha por passada: quem pediu (ator), de quem é (alvo) e o resultado de cada ação. */
  private publishRetry(actorId: string, userId: string, results: NickSyncRetryResult[]): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId, userId]);
      const target = people.target(userId);
      return {
        action: "account.nick_sync_retried",
        summary: `Nova tentativa no Discord: ${target.name}`,
        actor: people.actor(actorId),
        target,
        details: results.map((r) => ({ name: NICK_SYNC_ACTION_LABELS[r.action], value: nickSyncOutcomeText(r.outcome) })),
      };
    });
  }
}

/** Resultado de uma tentativa como a staff lê: `failed` vira o motivo; o resto diz o que houve de fato. */
function outcomeOf(result: { kind: "applied" } | { kind: "banned" } | { kind: "skipped" } | { kind: "failed"; reason: NickSyncOutcome }): NickSyncOutcome {
  if (result.kind === "failed") return result.reason;
  return result.kind;
}
