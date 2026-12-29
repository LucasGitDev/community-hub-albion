import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { clearNickSyncFailure, findDiscordIdByUserId, recordNickSyncFailure, type DbHandle } from "@albion-hub/db";
import { NICK_SYNC_ACTION_LABELS, nickSyncOutcomeText, type NickSyncAction, type NickSyncReason } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { planMemberSync } from "../domain/member-sync.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { NickDecisionService, type NickDecidedEvent } from "../members/nick-decision.service.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { DiscordNickSync } from "./discord-nick-sync.js";
import { DISCORD_MEMBER_ROLE_ID } from "./discord-member-role.token.js";
import type { ChannelPort } from "./channel-port.js";

export { DISCORD_MEMBER_ROLE_ID } from "./discord-member-role.token.js";

/**
 * Aplica no Discord o resultado da decisão de nick (TASK-014): apelido e cargo Membro em toda aprovação (TASK-034).
 * Roda depois do commit (hook do NickDecisionService). Falha do Discord nunca lança e nunca desfaz a aprovação (AC#3):
 * vira uma linha em `nick_sync_failures`, que a staff vê e pode tentar de novo (TASK-106).
 */
@Injectable()
export class DiscordMemberSync implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("DiscordMemberSync");
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly decisions: NickDecisionService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DiscordNickSync) private readonly nickSync: DiscordNickSync,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Inject(DISCORD_MEMBER_ROLE_ID) private readonly memberRolePort: ChannelPort,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.decisions.onDecided((event) => this.sync(event));
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async sync(event: NickDecidedEvent): Promise<void> {
    // Sem cargo Membro escolhido, a passada segue só com o apelido (TASK-122: falta de configuração não derruba nada).
    const memberRoleId = this.memberRolePort();
    const planned = planMemberSync({ decision: event.decision, nick: event.request.nick }, memberRoleId ?? "").filter((a) => a.kind !== "addRole" || memberRoleId !== null);
    if (planned.length === 0) return;
    const actions: NickSyncAction[] = planned.map((a) => (a.kind === "setNickname" ? "nickname" : "member_role"));
    const userId = event.request.userId;
    const requestId = event.request.id;
    let discordId: string | null;
    try {
      discordId = await findDiscordIdByUserId(this.handle.db, userId);
    } catch (error) {
      this.logger.error(`Sync Discord do pedido ${requestId}: falha ao buscar usuário: ${String(error)}`);
      return;
    }
    if (!discordId) {
      this.logger.error(`Sync Discord do pedido ${requestId}: usuário ${userId} não encontrado`);
      return;
    }
    const reason = `Nick aprovado pela staff (pedido ${requestId})`;
    // Uma pessoa por vez: a nova tentativa e outra aprovação dela esperam esta passada terminar.
    await this.nickSync.exclusive(userId, async () => {
      const failures: { action: NickSyncAction; reason: NickSyncReason }[] = [];
      // Cada ação é independente: apelido recusado não impede o cargo.
      for (const action of actions) {
        const result = await this.nickSync.attempt({ userId, discordId, action, auditReason: reason });
        if (result.kind === "failed") {
          failures.push({ action, reason: result.reason });
          await recordNickSyncFailure(this.handle.db, { userId, action, requestId, reason: result.reason });
        } else {
          // Deu certo, não precisou ou é banido (que não é falha): a linha antiga dessa ação sai.
          await clearNickSyncFailure(this.handle.db, { userId, action });
        }
      }
      if (failures.length > 0) await this.publishFailure(event, failures);
    });
  }

  /** Uma linha por passada: de quem foi a aprovação (ator), de quem é (alvo), o que falhou e por quê. */
  private publishFailure(event: NickDecidedEvent, failures: { action: NickSyncAction; reason: NickSyncReason }[]): Promise<void> {
    const userId = event.request.userId;
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [event.deciderUserId, userId]);
      const target = people.target(userId);
      return {
        action: "account.nick_sync_failed",
        summary: `Não aplicado no Discord: ${target.name}`,
        actor: people.actor(event.deciderUserId),
        target,
        recordId: event.request.id,
        details: failures.map((f) => ({ name: NICK_SYNC_ACTION_LABELS[f.action], value: nickSyncOutcomeText(f.reason) })),
      };
    });
  }
}
