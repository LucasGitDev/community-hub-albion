import { Inject, Injectable, Logger } from "@nestjs/common";
import { decideNickRequest, getNickRequest, type DbHandle, type NickDecision, type NickRequest } from "@albion-hub/db";
import { officialNick } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { ListenerSet } from "./listener-set.js";
import { OfficialNickService } from "./official-nick.service.js";

/** Evento emitido depois que a decisão foi gravada (TASK-014 aplica apelido/cargo no Discord). */
export interface NickDecidedEvent {
  decision: NickDecision;
  request: NickRequest;
  /** Nick vigente antes da decisão (null = primeira aprovação). Informativo: cargo Membro vem em toda aprovação (TASK-034). */
  previousGameNick: string | null;
  deciderUserId: string;
}

export type NickDecidedListener = (event: NickDecidedEvent) => void | Promise<void>;

export type NickDecisionResult = { ok: true; request: NickRequest } | { ok: false; reason: "not_found" | "not_pending" | "banned" };

/**
 * Único ponto de decisão de nick (doc-002): painel staff (TASK-013) e botões do embed (TASK-015) chamam este serviço.
 * Listeners rodam após o commit; falha de listener é logada e não desfaz a decisão (TASK-014 AC#3).
 */
@Injectable()
export class NickDecisionService {
  private readonly logger = new Logger(NickDecisionService.name);
  private readonly listeners = new ListenerSet<NickDecidedEvent>(this.logger, "Listener de decisão de nick");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Inject(OfficialNickService) private readonly official: OfficialNickService,
  ) {}

  /** Registra um listener (ex.: módulo do bot no onModuleInit). Retorna função pra remover. */
  onDecided(listener: NickDecidedListener): () => void {
    return this.listeners.add(listener);
  }

  approve(requestId: string, deciderUserId: string, note: string | null = null): Promise<NickDecisionResult> {
    return this.decide(requestId, "approved", deciderUserId, note);
  }

  /** Motivo obrigatório: validado no chamador (validateRejectionNote) e exigido aqui. */
  reject(requestId: string, deciderUserId: string, note: string): Promise<NickDecisionResult> {
    if (!note.trim()) throw new Error("Recusa exige motivo.");
    return this.decide(requestId, "rejected", deciderUserId, note.trim());
  }

  /**
   * Grafia do jogo para o pedido, consultada **antes** da transação (TASK-118, NJ1): a transação só a aceita se o
   * pedido travado ainda tiver o mesmo nick. null = nada a trocar (recusa, pedido sumiu ou a consulta não confirmou).
   */
  private async officialCandidate(requestId: string, decision: NickDecision): Promise<string | null> {
    if (decision !== "approved") return null;
    const request = await getNickRequest(this.handle.db, requestId);
    if (!request || request.status !== "pending") return null;
    const result = await this.official.lookupWithin(request.nick);
    if (!result) return null;
    const official = officialNick(request.nick, result);
    return official === request.nick ? null : official;
  }

  private async decide(requestId: string, decision: NickDecision, deciderUserId: string, note: string | null): Promise<NickDecisionResult> {
    const result = await decideNickRequest(this.handle.db, { requestId, decision, deciderUserId, note, officialNick: await this.officialCandidate(requestId, decision) });
    if (!result.ok) return result;
    const { request } = result;
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [deciderUserId, request.userId]);
      const approved = decision === "approved";
      return {
        action: approved ? "account.nick_approved" : "account.nick_rejected",
        summary: `${approved ? "Nick aprovado" : "Nick recusado"}: ${request.nick}`,
        actor: people.actor(deciderUserId),
        target: people.target(request.userId),
        recordId: request.id,
        details: [
          { name: "Nick", value: request.nick },
          ...(approved && result.previousGameNick ? [{ name: "Nick anterior", value: result.previousGameNick }] : []),
          ...(note ? [{ name: approved ? "Observação" : "Motivo", value: note }] : []),
        ],
      };
    });
    const event: NickDecidedEvent = { decision, request: result.request, previousGameNick: result.previousGameNick, deciderUserId };
    await this.listeners.emit(event, `request ${requestId}`);
    return { ok: true, request: result.request };
  }
}
