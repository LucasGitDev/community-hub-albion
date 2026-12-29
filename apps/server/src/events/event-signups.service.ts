import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  addLateEventSignup,
  getBanStatus,
  getEvent,
  joinEventRole,
  leaveEvent,
  listEventSignups,
  listEventsOccupancy,
  listMemberNicks,
  listUserEventSignups,
  listAddCandidates,
  loadAccess,
  listWaitlistAcceptCharges,
  moveEventSignup,
  removeEventSignup,
  type AddLateEventSignupResult,
  type DbHandle,
  type JoinEventRoleResult,
  type LeaveEventResult,
  type MoveEventSignupResult,
  type RemoveEventSignupResult,
  type SignupPrevious,
} from "@albion-hub/db";
import { canManageAnyEvent, defineAbilityFor, ENTRY_FEE_REFUND_REASONS, formatAmount, type EventDto, type EventMemberDto, type EventOccupancyDto, type EventSignupCandidateDto, type EventSignupDto, type EventSignupListItemDto } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelineAction, type TimelineEntry, type TimelinePublisher } from "../domain/timeline.js";
import { loadTimelinePeople, publishAfterCommit, TIMELINE_LOGGER } from "../timeline/timeline-people.js";
import { ListenerSet } from "../members/listener-set.js";

/** Emitido depois que a lista do evento mudou. O embed do Discord assina daqui (TASK-022). */
/**
 * Resultado da inscrição no serviço: o que o repo devolve, mais a recusa por banimento (TASK-050).
 * A recusa vive aqui, e não no repo, porque banimento é regra de acesso e não regra de vaga — mas vive
 * no **serviço**, e não no controller, para o botão do Discord e o painel recusarem igual.
 */
export type JoinSignupResult = JoinEventRoleResult | { ok: false; reason: "banned"; banReason: string };

/** Aceite de quem não está inscrito: a recusa por banimento vem antes de qualquer escrita (TASK-093, item 4). */
export type LateSignupResult = AddLateEventSignupResult | { ok: false; reason: "banned"; banReason: string };

/** Mover inscrito: a recusa por banimento vale só no aceite da espera com o evento em andamento (TASK-093, servidor). */
export type MoveSignupResult = MoveEventSignupResult | { ok: false; reason: "banned"; banReason: string };

export interface EventSignupChangedEvent {
  eventId: string;
  /** `join` cobre entrar, trocar de role e a adição no meio da call; `move` é o caller/owner mexendo na lista (AC#4); `remove` é a retirada em andamento (TASK-093). */
  change: "join" | "leave" | "move" | "remove";
  signup: EventSignupDto;
  /** Quem subiu da espera na mesma operação, se alguém subiu. */
  promoted: EventSignupDto | null;
}

/**
 * Inscrição em evento (TASK-022, Q27). Serviço único (doc-002): botão do embed no Discord, API do
 * painel e qualquer comando futuro passam por aqui, então a regra de vagas, espera e promoção é a
 * mesma em todo lugar. A trava de concorrência e a promoção automática ficam no repo, dentro da
 * transação; aqui só ficam os hooks pós-commit.
 */
@Injectable()
export class EventSignupsService {
  private readonly logger = new Logger(EventSignupsService.name);
  private readonly listeners = new ListenerSet<EventSignupChangedEvent>(this.logger, "Listener de inscrição de evento");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {}

  /** Registra um listener (o embed do bot). Retorna função pra remover. */
  onSignupChanged(listener: (event: EventSignupChangedEvent) => void | Promise<void>): () => void {
    return this.listeners.add(listener);
  }

  list(eventId: string): Promise<EventSignupDto[]> {
    return listEventSignups(this.handle.db, eventId);
  }

  /** Ocupação por vaga dos eventos listados: o painel desenha "2/5" sem uma consulta por evento (TASK-023). */
  occupancy(eventIds: readonly string[]): Promise<EventOccupancyDto[]> {
    return listEventsOccupancy(this.handle.db, eventIds);
  }

  /** Inscrições ativas de quem está olhando o painel (AC#1). */
  mine(userId: string, eventIds: readonly string[]): Promise<EventSignupDto[]> {
    return listUserEventSignups(this.handle.db, userId, eventIds);
  }

  /** Nome de exibição de cada pessoa citada na tela (inscritos e owner). */
  members(userIds: readonly string[]): Promise<EventMemberDto[]> {
    return listMemberNicks(this.handle.db, userIds);
  }

  /**
   * Lista do evento como a tela de inscritos a mostra: as inscrições, o nome de quem aparece (inscritos e
   * owner) e, para quem edita (`canEdit`), se aceitar agora cobra a taxa na espera (TASK-093). Compartilhada
   * pela lista de inscritos e pela página do evento, para que as duas digam a mesma coisa.
   */
  async roster(event: Pick<EventDto, "id" | "ownerUserId">, canEdit: boolean): Promise<{ signups: EventSignupListItemDto[]; members: EventMemberDto[] }> {
    const signups = await this.list(event.id);
    const members = await this.members([event.ownerUserId, ...signups.map((s) => s.userId)]);
    if (!canEdit) return { signups, members };
    // `chargeOnAccept` só para quem edita e só na espera: diz se aceitar agora cobra a taxa, para a tela avisar antes (TASK-093).
    const charging = new Set(await this.acceptCharges(event.id));
    return { signups: signups.map((s) => (s.status === "waitlist" ? { ...s, chargeOnAccept: charging.has(s.id) } : s)), members };
  }

  /** Entra numa role ou troca de role (AC#2/AC#3). Fora de `open` é recusado (AC#5). */
  async join(eventId: string, userId: string, slotId: string): Promise<JoinSignupResult> {
    const ban = await getBanStatus(this.handle.db, userId);
    if (ban) return { ok: false, reason: "banned", banReason: ban.banReason };
    const result = await joinEventRole(this.handle.db, { eventId, userId, slotId });
    if (result.ok) await this.emit(eventId, "join", result);
    // Inscrição em si não vai para a timeline (T8); a **cobrança** vai, porque é dinheiro saindo.
    if (result.ok && result.charged) await this.publishFee("economy.entry_fee_charged", result.signup, result.charged, null);
    return result;
  }

  async leave(eventId: string, userId: string): Promise<LeaveEventResult> {
    const result = await leaveEvent(this.handle.db, { eventId, userId });
    if (result.ok) await this.emit(eventId, "leave", result);
    if (result.ok && result.refunded) await this.publishFee("economy.entry_fee_refunded", result.signup, result.refunded, ENTRY_FEE_REFUND_REASONS.left);
    return result;
  }

  /**
   * Inscrição no meio da call (TASK-086, PE7/PE8), pela pergunta do bot **ou** pelo painel (TASK-093, item 4).
   * Passa pelo serviço para a lista publicada no Discord atualizar, e a timeline sai daqui, uma vez só.
   */
  async addLate(input: { eventId: string; userId: string; slotId: string; actorUserId: string }): Promise<LateSignupResult> {
    const ban = await getBanStatus(this.handle.db, input.userId);
    if (ban) return { ok: false, reason: "banned", banReason: ban.banReason };
    // Quem só conduz os próprios eventos só adiciona quem está na call agora (TASK-093). Staff e admin, não.
    const requiredCallChannelId = (await this.mayAddAnyone(input.actorUserId)) ? undefined : await this.callChannelOf(input.eventId);
    const result = await addLateEventSignup(this.handle.db, { ...input, requiredCallChannelId });
    if (!result.ok) return result;
    await this.emit(input.eventId, "join", result);
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const [people, event] = await Promise.all([loadTimelinePeople(this.handle.db, [input.actorUserId, input.userId]), getEvent(this.handle.db, input.eventId)]);
      return {
        action: "event.late_signup_added",
        summary: `Inscrito no meio da call: ${event?.name ?? "evento"}`,
        actor: people.actor(input.actorUserId),
        target: people.target(input.userId),
        recordId: result.signup.id,
        details: [
          { name: "Evento", value: event?.name ?? "evento" },
          { name: "Role", value: result.signup.roleName },
          { name: "Presença conta a partir de", value: result.presenceFrom.toISOString() },
          ...(result.charged ? [{ name: "Taxa de entrada", value: formatAmount(result.charged, "buffunfa") }] : []),
        ],
      };
    });
    return result;
  }

  /** Caller/owner move alguém entre role e espera (AC#4). Com o evento em andamento, publica a troca ou o aceite (TASK-093). */
  async move(eventId: string, userId: string, target: { kind: "role"; slotId: string } | { kind: "waitlist" }, actorUserId: string): Promise<MoveSignupResult> {
    // Aceite da espera com o evento rodando cobra a taxa de novo: banido não entra (mesma regra do addLate).
    // Troca de confirmado e tirada seguem livres (o banido já estava dentro).
    if (target.kind === "role" && (await this.isWaitingWhileRunning(eventId, userId))) {
      const ban = await getBanStatus(this.handle.db, userId);
      if (ban) return { ok: false, reason: "banned", banReason: ban.banReason };
    }
    const result = await moveEventSignup(this.handle.db, { eventId, userId, target, actorUserId });
    if (!result.ok) return result;
    await this.emit(eventId, "move", result);
    // Antes do início a lista muda sem registro próprio (T8). Em andamento cada mudança é uma decisão do caller, e fica registrada.
    if (result.eventStatus === "running") await this.publishRunningMove(result, actorUserId);
    return result;
  }

  private async isWaitingWhileRunning(eventId: string, userId: string): Promise<boolean> {
    const event = await getEvent(this.handle.db, eventId);
    if (event?.status !== "running") return false;
    const [current] = await listUserEventSignups(this.handle.db, userId, [eventId]);
    return current?.status === "waitlist";
  }

  /** Tira um inscrito com o evento em andamento (TASK-093, item 5). Não devolve taxa (F6-13). */
  async remove(eventId: string, userId: string, actorUserId: string): Promise<RemoveEventSignupResult> {
    const result = await removeEventSignup(this.handle.db, { eventId, userId, actorUserId });
    if (!result.ok) return result;
    await this.emit(eventId, "remove", { ...result, promoted: null });
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const [people, event] = await Promise.all([loadTimelinePeople(this.handle.db, [actorUserId, userId]), getEvent(this.handle.db, eventId)]);
      const eventName = event?.name ?? "evento";
      return {
        action: "event.signup_removed",
        summary: `Tirado do evento: ${eventName}`,
        actor: people.actor(actorUserId),
        target: people.target(userId),
        recordId: result.signup.id,
        details: [
          { name: "Evento", value: eventName },
          { name: "Antes", value: describePrevious(result.previous) },
          { name: "Depois", value: "fora do evento" },
        ],
      };
    });
    return result;
  }

  /** Quem o caller pode aceitar agora, pela busca do painel (TASK-093). Quem chama já checou dono/staff e o estado. */
  async addCandidates(eventId: string, search: string, actorUserId: string): Promise<EventSignupCandidateDto[]> {
    const callChannelId = (await this.mayAddAnyone(actorUserId)) ? undefined : await this.callChannelOf(eventId);
    return listAddCandidates(this.handle.db, { eventId, search, callChannelId });
  }

  /**
   * Gere qualquer evento (`events:manage` ou admin)? Só esses adicionam quem não está na call (TASK-093). A
   * permissão vem do banco agora (TASK-052.02), pela mesma leitura que o resto do servidor usa.
   */
  private async mayAddAnyone(actorUserId: string): Promise<boolean> {
    return canManageAnyEvent(defineAbilityFor({ id: actorUserId, ...(await loadAccess(this.handle.db, actorUserId)) }));
  }

  /** Canal de voz do evento: é onde "estar na call" é conferido. `null` quando o evento ainda não tem canal. */
  private async callChannelOf(eventId: string): Promise<string | null> {
    return (await getEvent(this.handle.db, eventId))?.voiceChannelId ?? null;
  }

  /** Ids da espera que aceitar agora cobraria taxa. Quem chama só pode ser quem edita o evento (o controller decide). */
  acceptCharges(eventId: string): Promise<string[]> {
    return listWaitlistAcceptCharges(this.handle.db, eventId);
  }

  /**
   * Registro de troca ou aceite com o evento em andamento (TASK-093). Confirmado trocando de role é
   * `event.signup_role_changed`; quem estava na espera e ganha vaga é `event.signup_accepted`, com a taxa
   * cobrada de novo no mesmo registro. Falha de montagem vira aviso no log e a troca segue.
   */
  private publishRunningMove(result: Extract<MoveEventSignupResult, { ok: true }>, actorUserId: string): Promise<void> {
    const accepted = result.previous.status === "waitlist";
    return publishAfterCommit(this.timeline, this.logger, async (): Promise<TimelineEntry> => {
      const [people, event] = await Promise.all([loadTimelinePeople(this.handle.db, [actorUserId, result.signup.userId]), getEvent(this.handle.db, result.signup.eventId)]);
      const eventName = event?.name ?? "evento";
      const action: TimelineAction = accepted ? "event.signup_accepted" : "event.signup_role_changed";
      const details = [
        { name: "Evento", value: eventName },
        { name: "Antes", value: describePrevious(result.previous) },
        { name: "Depois", value: accepted ? `confirmado: ${result.signup.roleName}` : result.signup.roleName },
        ...(accepted ? [{ name: "Presença conta a partir de", value: result.signup.createdAt }] : []),
        ...(result.charged ? [{ name: "Taxa de entrada", value: formatAmount(result.charged, "buffunfa") }] : []),
      ];
      return {
        action,
        summary: `${accepted ? "Aceito da espera" : "Trocou de role"}: ${eventName}`,
        actor: people.actor(actorUserId),
        target: people.target(result.signup.userId),
        recordId: result.signup.id,
        details,
      };
    });
  }

  /** Timeline (TASK-078): taxa de entrada cobrada ou devolvida, depois do commit da inscrição (T5). */
  private publishFee(action: TimelineAction, signup: EventSignupDto, amount: bigint, reason: string | null): Promise<void> {
    return publishAfterCommit(this.timeline, TIMELINE_LOGGER, async () => {
      const [people, event] = await Promise.all([loadTimelinePeople(this.handle.db, [signup.userId]), getEvent(this.handle.db, signup.eventId)]);
      const eventName = event?.name ?? "evento";
      return {
        action,
        summary: `${action === "economy.entry_fee_charged" ? "Taxa de entrada cobrada" : "Taxa de entrada devolvida"}: ${eventName}`,
        actor: people.actor(signup.userId),
        target: { name: eventName, id: signup.eventId },
        amounts: [{ value: amount, currency: "buffunfa" as const }],
        recordId: signup.id,
        ...(reason ? { details: [{ name: "Motivo", value: reason }] } : {}),
      };
    });
  }

  private emit(eventId: string, change: EventSignupChangedEvent["change"], result: { signup: EventSignupDto; promoted: EventSignupDto | null }): Promise<void> {
    return this.listeners.emit({ eventId, change, signup: result.signup, promoted: result.promoted }, `evento ${eventId}`);
  }
}

/** "Tank (confirmado)" / "Tank (espera 2)": o que a inscrição era antes da mudança, numa linha. */
function describePrevious(previous: SignupPrevious): string {
  const status = previous.status === "confirmed" ? "confirmado" : `espera ${previous.position}`;
  return `${previous.roleName} (${status})`;
}
