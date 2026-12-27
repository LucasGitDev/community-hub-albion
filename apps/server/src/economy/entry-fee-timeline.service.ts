import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { DbHandle } from "@albion-hub/db";
import { ENTRY_FEE_REFUND_REASONS, formatAmount } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { EventsService, type EventTransitionEvent } from "../events/events.service.js";
import { loadTimelinePeople, publishAfterCommit, TIMELINE_LOGGER } from "../timeline/timeline-people.js";

/**
 * Devolução da taxa de entrada **em lote** na timeline (TASK-078): cancelar o evento devolve a todos
 * (F6-14) e iniciar devolve a quem ficou na espera. As duas acontecem dentro da transação da transição,
 * no repo de eventos, que devolve os estornos gravados no próprio evento (`refunds`). Aqui o listener de
 * transição, que roda **depois do commit**, só monta o registro consolidado com essa lista (AC#3).
 *
 * Não se lê o ledger para achar os estornos: quem foi devolvido vem da transição, não de um texto. O
 * motivo (`ENTRY_FEE_REFUND_REASONS`) serve só para mostrar no registro.
 */
@Injectable()
export class EntryFeeTimelineService implements OnModuleInit {
  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {}

  onModuleInit(): void {
    this.events.onEventTransition((event) => this.onTransition(event));
  }

  async onTransition({ event, to, actorUserId, refunds }: EventTransitionEvent): Promise<void> {
    if (refunds.length === 0) return;
    // Só cancelar e iniciar devolvem em lote (ver `applyEventTransition`); fora do cancelamento, o início é o único caso.
    const reason = to === "cancelled" ? ENTRY_FEE_REFUND_REASONS.cancelled : ENTRY_FEE_REFUND_REASONS.waitlisted;
    await publishAfterCommit(this.timeline, TIMELINE_LOGGER, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId, ...refunds.map((r) => r.userId)]);
      return {
        action: "economy.entry_fee_refunded" as const,
        summary: `Taxa de entrada devolvida em lote: ${event.name}`,
        actor: people.actor(actorUserId),
        target: { name: event.name, id: event.id },
        amounts: [{ value: refunds.reduce((sum, r) => sum + r.amount, 0n), currency: "buffunfa" as const, label: "Total devolvido" }],
        recordId: event.id,
        details: [{ name: "Motivo", value: reason }],
        list: { title: "Devolvidos", items: refunds.map((r) => `${people.name(r.userId)}: ${formatAmount(r.amount, "buffunfa")}`) },
      };
    });
  }
}
