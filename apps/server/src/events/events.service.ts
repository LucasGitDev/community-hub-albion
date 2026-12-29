import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  addEventRole,
  applyEventTransition,
  changeEventDetails,
  changeEventEntryFee,
  changeEventRoleSlots,
  changeEventSchedule,
  closeDueEvents,
  createEvent,
  getEvent,
  reopenEvent,
  listEventOwnerHistory,
  listEventSignupMembers,
  listTimelineUsers,
  listEvents,
  transferEventOwner,
  removeEventRole,
  renameEventRole,
  type AddEventRoleResult,
  type ChangeEventRoleSlotsResult,
  type ChangeEventScheduleResult,
  type RemoveEventRoleResult,
  type RenameEventRoleResult,
  type CreateEventResult,
  type EventScheduleChangeInput,
  type DbHandle,
  type EntryFeeRefund,
  type EventEditableFields,
  type EventEditResult,
  type EventTransitionPrecondition,
  type EventTransitionResult,
  type ReopenEventInput,
  type ReopenEventResult,
  type TransferEventOwnerResult,
} from "@albion-hub/db";
import { EVENT_ROLES_LIMIT, EVENT_TRANSITIONS, formatAmount, formatBrasilia, type EventCreateInput, type EventRoleAddInput, type EventUpdateInput, type EventDto, type EventListQuery, type EventOwnerChangeDto, type EventSignupDto, type EventStatus, type EventTransition } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelineAction, type TimelineActor, type TimelineEntry, type TimelinePublisher } from "../domain/timeline.js";
import { ListenerSet } from "../members/listener-set.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";

/** Ação da timeline de cada estado novo do evento (TASK-077). */
const TRANSITION_ACTIONS: Record<EventStatus, { action: TimelineAction; verb: string } | null> = {
  draft: null,
  open: { action: "event.opened", verb: "Inscrições abertas" },
  closed: { action: "event.signups_closed", verb: "Inscrições fechadas" },
  running: { action: "event.started", verb: "Evento iniciado" },
  finished: { action: "event.finished", verb: "Evento finalizado" },
  cancelled: { action: "event.cancelled", verb: "Evento cancelado" },
  archived: { action: "event.archived", verb: "Evento arquivado" },
};

/** Ator do fechamento no horário: não há pessoa, é o job (TASK-077). */
const AUTO_CLOSE_ACTOR: TimelineActor = { kind: "system", name: "Fechamento automático" };

/** Evento emitido depois que a transição foi gravada. TASK-022 (embed) e TASK-024 (canal de voz) assinam aqui. */
export interface EventTransitionEvent {
  event: EventDto;
  from: EventStatus;
  to: EventStatus;
  /** Ação chamada (`start`, `cancel`...), `auto-close` quando foi o fechamento automático (AC#5) ou `reopen` (TASK-094). */
  transition: EventTransition | "auto-close" | "reopen";
  /** Quem pediu; null quando foi o job. */
  actorUserId: string | null;
  /** Motivo escrito no cancelamento (TASK-025); null nas outras transições. */
  reason?: string | null;
  /** Taxa devolvida em lote por esta transição (TASK-078); vazia quando não houve devolução. */
  refunds: EntryFeeRefund[];
}

export type EventTransitionListener = (event: EventTransitionEvent) => void | Promise<void>;

/** Campo editável à mão que mudou de valor. `from`/`to` são o valor como o banco guarda (taxa em inteiro). */
export interface EventFieldChange {
  field: keyof EventEditableFields;
  from: string | null;
  to: string | null;
}

/**
 * Evento emitido depois do commit quando nome, descrição ou taxa mudam de verdade (ME8). Salvar sem
 * mudar nada não emite. Quem assina (embed do Discord, e as tasks de maleabilidade depois) refaz o que
 * depende desses campos a partir do `event` já gravado.
 */
export interface EventEditedEvent {
  event: EventDto;
  changes: EventFieldChange[];
  actorUserId: string;
}

export type EventEditedListener = (event: EventEditedEvent) => void | Promise<void>;

/**
 * Evento emitido depois do commit quando o número de vagas de uma role muda de verdade (TASK-091). Quem
 * escuta refaz o embed uma vez; `promoted` vai junto para quem quiser avisar quem subiu da espera.
 */
export interface EventRoleSlotsChangedEvent {
  event: EventDto;
  slotId: string;
  roleName: string;
  before: number;
  after: number;
  promoted: EventSignupDto[];
  actorUserId: string;
}

export type EventRoleSlotsChangedListener = (event: EventRoleSlotsChangedEvent) => void | Promise<void>;

/** O que mudou na lista de roles de um evento (TASK-092, ME6). `renamed` leva quantas inscrições ativas mudaram de nome. */
export type EventRoleListChange =
  | { kind: "added"; slotId: string; name: string; slots: number; buffunfaValue: bigint }
  | { kind: "renamed"; slotId: string; before: string; after: string; signupsRenamed: number }
  | { kind: "removed"; slotId: string; name: string };

/**
 * Evento emitido depois do commit quando uma role é adicionada, renomeada ou tirada do evento (TASK-092).
 * Quem escuta refaz o embed uma vez, pelo mesmo caminho da troca de vagas.
 */
export interface EventRolesEditedEvent {
  event: EventDto;
  change: EventRoleListChange;
  actorUserId: string;
}

export type EventRolesEditedListener = (event: EventRolesEditedEvent) => void | Promise<void>;

/**
 * Evento emitido depois do commit quando o prêmio em Buffunfa de uma role muda de verdade (TASK-090). Só
 * sai com ao menos uma role de valor diferente: valor igual não emite. Quem escuta refaz o embed uma vez.
 */
export interface EventRoleBuffunfaChangedEvent {
  event: EventDto;
  changes: { slotId: string; name: string; before: bigint; after: bigint }[];
  actorUserId: string;
}

export type EventRoleBuffunfaChangedListener = (event: EventRoleBuffunfaChangedEvent) => void | Promise<void>;

/** Ação e rótulo da timeline de cada campo editado (ME8: um registro por campo, com antes e depois). */
const EDIT_FIELDS: Record<keyof EventEditableFields, { action: TimelineAction; label: string }> = {
  name: { action: "event.name_changed", label: "Nome" },
  description: { action: "event.description_changed", label: "Descrição" },
  entryFee: { action: "event.entry_fee_changed", label: "Taxa de entrada" },
  startsAt: { action: "event.starts_at_changed", label: "Início" },
  signupsCloseAt: { action: "event.signups_close_changed", label: "Fechamento das inscrições" },
};

/**
 * Único ponto de mudança de estado de evento (doc-002): comando do bot, botão do embed e painel
 * chamam este serviço, nunca o repo direto. A validação da transição é da máquina compartilhada
 * (@albion-hub/shared), aplicada dentro da transação do repo.
 * Listeners rodam depois do commit; falha de listener é logada e não desfaz a transição.
 */
@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);
  private readonly listeners = new ListenerSet<EventTransitionEvent>(this.logger, "Listener de transição de evento");
  private readonly editListeners = new ListenerSet<EventEditedEvent>(this.logger, "Listener de edição de evento");
  private readonly roleSlotsListeners = new ListenerSet<EventRoleSlotsChangedEvent>(this.logger, "Listener de vagas de evento");
  private readonly roleBuffunfaListeners = new ListenerSet<EventRoleBuffunfaChangedEvent>(this.logger, "Listener de prêmio por role");
  private readonly rolesEditedListeners = new ListenerSet<EventRolesEditedEvent>(this.logger, "Listener de roles do evento");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {}

  /** Registra um listener (ex.: módulo do bot no onModuleInit). Retorna função pra remover. */
  onEventTransition(listener: EventTransitionListener): () => void {
    return this.listeners.add(listener);
  }

  /** Listener de correção de nome, descrição ou taxa (ME8). Retorna função pra remover. */
  onEventEdited(listener: EventEditedListener): () => void {
    return this.editListeners.add(listener);
  }

  /** Listener de mudança de vagas de role (TASK-091). Retorna função pra remover. */
  onRoleSlotsChanged(listener: EventRoleSlotsChangedListener): () => void {
    return this.roleSlotsListeners.add(listener);
  }

  /** Listener de roles adicionadas, renomeadas ou tiradas (TASK-092). Retorna função pra remover. */
  onRolesEdited(listener: EventRolesEditedListener): () => void {
    return this.rolesEditedListeners.add(listener);
  }

  /** Listener de prêmio por role (TASK-090). Retorna função pra remover. */
  onRoleBuffunfaChanged(listener: EventRoleBuffunfaChangedListener): () => void {
    return this.roleBuffunfaListeners.add(listener);
  }

  /**
   * Avisa que o prêmio de uma ou mais roles mudou. Quem chama já gravou e já conferiu que houve mudança
   * (`changes` não vazio): o serviço de Buffunfa por presença faz isso, depois do commit (TASK-090).
   */
  async notifyRoleBuffunfaChanged(input: EventRoleBuffunfaChangedEvent): Promise<void> {
    await this.roleBuffunfaListeners.emit(input, `evento ${input.event.id}`);
  }

  /**
   * Arquivar exige que não haja loot split em rascunho (TASK-044, AC#4). O split não existe ainda —
   * ele nasce na F5 (TASK-027/028) —, então o default aqui é "não há nada pendente" e a F5 registra a
   * consulta real com `setArchivePrecondition`, sem reabrir este serviço nem o repo.
   *
   * A função roda **dentro** da transação da transição, com o evento já travado por `for update`:
   * é isso que impede a corrida entre conferir os splits e gravar o `archived`.
   */
  private archivePrecondition: EventTransitionPrecondition = () => Promise.resolve(null);

  setArchivePrecondition(precondition: EventTransitionPrecondition): void {
    this.archivePrecondition = precondition;
  }

  /** Cria o evento; quem cria vira owner (Q21, AC#1). */
  async create(input: EventCreateInput, actorUserId: string): Promise<CreateEventResult> {
    const { templateId, name, description, startsAt, signupsCloseAt } = input;
    const result = await createEvent(this.handle.db, { templateId, name, description, startsAt, signupsCloseAt, ownerUserId: actorUserId, createdBy: actorUserId });
    if (result.ok) {
      const { event } = result;
      await publishAfterCommit(this.timeline, this.logger, async () => {
        const people = await loadTimelinePeople(this.handle.db, [actorUserId]);
        return {
          action: "event.created",
          summary: `Evento criado: ${event.name}`,
          actor: people.actor(actorUserId),
          recordId: event.id,
          details: [
            { name: "Template", value: event.templateName ?? event.templateId },
            { name: "Início", value: event.startsAt ?? "sem data" },
          ],
        };
      });
    }
    return result;
  }

  get(id: string): Promise<EventDto | null> {
    return getEvent(this.handle.db, id);
  }

  list(filters: EventListQuery): Promise<EventDto[]> {
    return listEvents(this.handle.db, filters);
  }

  /**
   * Taxa de entrada do evento (TASK-058, F6-12). Serviço único (doc-002): painel, comando e botão
   * passam por aqui. Quem decide **quando** ainda dá para mexer é o controller, com `entryFeeEditable`.
   * Mudança de valor publica antes e depois na timeline e refaz o embed (ME8).
   */
  async setEntryFee(id: string, entryFee: bigint, actorUserId: string): Promise<EventDto | null> {
    return this.afterEdit(id, actorUserId, await changeEventEntryFee(this.handle.db, id, entryFee));
  }

  /**
   * Muda o número de vagas de uma role do evento já criado (TASK-091, ME1 a ME5). Serviço único (doc-002):
   * o painel e um comando futuro passam por aqui. Quem decide estado, role e recusa é a transação do repo.
   *
   * Só publica quando o número mudou de verdade. Depois do commit sai **um** registro na timeline (ator,
   * evento, role, antes e depois, quem subiu da espera) e **um** aviso para refazer o embed. Quem subiu
   * não ganha registro próprio (T8). Falha de timeline ou de listener é logada e não desfaz a mudança.
   */
  async setRoleSlots(eventId: string, slotId: string, slots: number, actorUserId: string): Promise<ChangeEventRoleSlotsResult> {
    const result = await changeEventRoleSlots(this.handle.db, { eventId, slotId, slots });
    if (!result.ok || !result.changed) return result;
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId, ...result.promoted.map((p) => p.userId)]);
      const promotedNames = result.promoted.map((p) => people.name(p.userId));
      return {
        action: "event.role_slots_changed",
        summary: `Vagas alteradas: ${result.event.name} · ${result.roleName}`,
        actor: people.actor(actorUserId),
        target: { name: result.event.name, id: result.event.id },
        recordId: result.event.id,
        details: [
          { name: "Role", value: result.roleName },
          { name: "Antes", value: String(result.before) },
          { name: "Depois", value: String(result.after) },
          { name: "Promovidos da espera", value: promotedNames.length === 0 ? "ninguém" : String(promotedNames.length) },
        ],
        ...(promotedNames.length > 0 ? { list: { title: "Promovidos da espera", items: promotedNames } } : {}),
      };
    });
    await this.roleSlotsListeners.emit({ event: result.event, slotId, roleName: result.roleName, before: result.before, after: result.after, promoted: result.promoted, actorUserId }, `evento ${eventId}`);
    return result;
  }

  /**
   * Adiciona uma role ao evento já criado (TASK-092, ME6). Serviço único: painel e comando passam por aqui.
   * A regra (estado, nome repetido, limite, catálogo) é do repo, sob a trava do evento. Depois do commit,
   * sai um registro na timeline (antes e depois) e um aviso para refazer o embed.
   */
  async addRole(eventId: string, input: EventRoleAddInput, actorUserId: string): Promise<AddEventRoleResult> {
    const result = await addEventRole(this.handle.db, {
      eventId,
      roleId: input.roleId,
      name: input.name,
      slots: input.slots,
      buffunfaValue: input.buffunfaValue ?? 0n,
      limit: EVENT_ROLES_LIMIT,
    });
    if (result.ok) {
      await this.afterRoleListEdit(eventId, actorUserId, { kind: "added", slotId: result.slotId, name: result.name, slots: result.slots, buffunfaValue: result.buffunfaValue });
    }
    return result;
  }

  /**
   * Renomeia uma role do evento (TASK-092, ME6). Mantém a vaga e os inscritos; as inscrições ativas passam a
   * mostrar o nome novo, e as canceladas ficam com o nome de quando saíram (ver `renameEventRole`).
   */
  async renameRole(eventId: string, slotId: string, name: string, actorUserId: string): Promise<RenameEventRoleResult> {
    const result = await renameEventRole(this.handle.db, { eventId, slotId, name });
    if (result.ok && result.changed) {
      await this.afterRoleListEdit(eventId, actorUserId, { kind: "renamed", slotId, before: result.before, after: result.after, signupsRenamed: result.signupsRenamed });
    }
    return result;
  }

  /**
   * Tira uma role do evento (TASK-092, ME6). Recusa com gente inscrita e recusa tirar a última role; a regra
   * é do repo. A linha fica, marcada como tirada: o histórico de quem saiu continua apontando para ela.
   */
  async removeRole(eventId: string, slotId: string, actorUserId: string): Promise<RemoveEventRoleResult> {
    const result = await removeEventRole(this.handle.db, { eventId, slotId });
    if (result.ok) await this.afterRoleListEdit(eventId, actorUserId, { kind: "removed", slotId, name: result.roleName });
    return result;
  }

  /**
   * Depois do commit (T5): um registro na timeline com ator, evento, antes e depois, e um aviso para refazer
   * o embed. Falha de timeline ou de listener é logada e nunca chega a quem mexeu: a mudança já está gravada.
   */
  private async afterRoleListEdit(eventId: string, actorUserId: string, change: EventRoleListChange): Promise<void> {
    const loaded: { event?: EventDto } = {};
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const event = await getEvent(this.handle.db, eventId);
      if (!event) return null;
      loaded.event = event;
      const people = await loadTimelinePeople(this.handle.db, [actorUserId]);
      return roleListEntry(event, change, people.actor(actorUserId));
    });
    if (loaded.event) await this.rolesEditedListeners.emit({ event: loaded.event, change, actorUserId }, `evento ${eventId}`);
  }

  /**
   * Muda início e/ou fechamento das inscrições (TASK-094, ME7). Serviço único (doc-002): painel e comando
   * passam por aqui. A regra de estado e de ordem é do repo, sob trava; depois do commit, a mesma rotina de
   * edição publica um registro por horário que mudou (ME8) e refaz o embed. Horário igual não publica nada.
   */
  async changeSchedule(id: string, input: EventScheduleChangeInput, actorUserId: string): Promise<ChangeEventScheduleResult> {
    const result = await changeEventSchedule(this.handle.db, id, input);
    if (result.ok) await this.afterEdit(id, actorUserId, result.edit);
    return result;
  }

  /**
   * Reabre inscrições fechadas antes do início (TASK-094, ME7). Serviço único: quem decide é o repo, sob
   * trava. Depois do commit sai **um** registro de reabertura (estado, fechamento antes e depois, início se
   * mudou, quem subiu da espera) e o evento vai ao listener de transição como `reopen`, para o embed
   * reativar os botões. Não é uma transição `open`: não tem o registro "Inscrições abertas" de sempre.
   */
  async reopen(id: string, input: ReopenEventInput, actorUserId: string): Promise<ReopenEventResult> {
    const result = await reopenEvent(this.handle.db, id, input);
    if (!result.ok) return result;
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId, ...result.promoted.map((p) => p.userId)]);
      return reopenEntry(result, people.actor(actorUserId), result.promoted.map((p) => people.name(p.userId)));
    });
    await this.listeners.emit({ event: result.event, from: "closed", to: "open", transition: "reopen", actorUserId, refunds: [] }, `evento ${id}`);
    return result;
  }

  /**
   * Corrige nome e descrição do evento (TASK-029, AC#2). Quem barra evento arquivado é o
   * `assertEventEditable` do controller, pelo mesmo caminho da taxa: uma frase só para todo o acerto.
   * Mudança de valor publica antes e depois na timeline e refaz o embed (ME8).
   */
  async update(id: string, fields: EventUpdateInput, actorUserId: string): Promise<EventDto | null> {
    return this.afterEdit(id, actorUserId, await changeEventDetails(this.handle.db, id, fields));
  }

  /**
   * Depois do commit (T5): compara o que estava gravado com o que ficou, publica um registro por campo
   * que mudou e emite `onEventEdited`. Nada muda, nada sai. Falha de timeline ou de listener é logada
   * e nunca chega a quem editou (AC#3, AC#4): a edição já está gravada.
   */
  private async afterEdit(id: string, actorUserId: string, result: EventEditResult | null): Promise<EventDto | null> {
    if (!result) return null;
    const changes = diffEditableFields(result.before, result.after);
    if (changes.length === 0) return result.event;
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId]);
      const actor = people.actor(actorUserId);
      return changes.map((change) => editEntry(result.event, change, actor));
    });
    await this.editListeners.emit({ event: result.event, changes, actorUserId }, `evento ${id}`);
    return result.event;
  }

  ownerHistory(id: string): Promise<EventOwnerChangeDto[]> {
    return listEventOwnerHistory(this.handle.db, id);
  }

  /**
   * Muda o estado do evento. `reason` só é gravado no cancelamento (TASK-025) e as inscrições ativas
   * são canceladas junto, dentro da transação do repo — quem escuta já recebe o evento com tudo feito.
   */
  async transition(id: string, transition: EventTransition, actorUserId: string, reason: string | null = null): Promise<EventTransitionResult> {
    const to = EVENT_TRANSITIONS[transition];
    const result = await applyEventTransition(this.handle.db, id, to, { reason, ...(to === "archived" ? { precondition: this.archivePrecondition } : {}) });
    if (result.ok) {
      await publishAfterCommit(this.timeline, this.logger, async () => {
        const people = await loadTimelinePeople(this.handle.db, [actorUserId]);
        return this.transitionEntry(result.event, result.from, to, people.actor(actorUserId));
      });
      await this.listeners.emit({ event: result.event, from: result.from, to, transition, actorUserId, reason: result.event.cancelReason, refunds: result.refunds }, `evento ${id}`);
    }
    return result;
  }

  async transferOwner(id: string, toUserId: string, actorUserId: string): Promise<TransferEventOwnerResult> {
    return transferEventOwner(this.handle.db, id, toUserId, actorUserId);
  }

  /** Fechamento automático da inscrição (AC#5). Emite a mesma transição para quem escuta. */
  async closeDue(now: Date): Promise<EventDto[]> {
    const closed = await closeDueEvents(this.handle.db, now);
    for (const event of closed) {
      await publishAfterCommit(this.timeline, this.logger, () => this.transitionEntry(event, "open", "closed", AUTO_CLOSE_ACTOR));
      await this.listeners.emit({ event, from: "open", to: "closed", transition: "auto-close", actorUserId: null, refunds: [] }, `evento ${event.id}`);
    }
    return closed;
  }

  /**
   * Registro de uma transição já gravada. O fechamento das inscrições leva a lista de quem estava inscrito,
   * com role e posição (T8): é o único momento em que a inscrição aparece na timeline — entrar, sair e
   * mover não publicam uma a uma.
   */
  private async transitionEntry(event: EventDto, from: EventStatus, to: EventStatus, actor: TimelineActor): Promise<TimelineEntry> {
    const meta = TRANSITION_ACTIONS[to] ?? { action: "event.transitioned" as const, verb: "Evento mudou de estado" };
    const details = [{ name: "Estado", value: `${from} → ${to}` }];
    if (to === "cancelled" && event.cancelReason) details.push({ name: "Motivo", value: event.cancelReason });
    const entry: TimelineEntry = { action: meta.action, summary: `${meta.verb}: ${event.name}`, actor, recordId: event.id, details };
    if (to !== "closed") return entry;

    const signups = await listEventSignupMembers(this.handle.db, event.id);
    const names = await listTimelineUsers(this.handle.db, signups.map((s) => s.userId));
    const confirmed = signups.filter((s) => s.status === "confirmed").length;
    details.push({ name: "Confirmados", value: String(confirmed) }, { name: "Na espera", value: String(signups.length - confirmed) });
    const items = signups.map((s) => `${names.get(s.userId)?.name ?? s.gameNick ?? "Membro"} · ${s.roleName} · ${s.status === "confirmed" ? "confirmado" : `espera ${s.position}`}`);
    return { ...entry, list: { title: "Inscritos", items } };
  }
}

/** Registro da timeline de uma mudança na lista de roles (TASK-092): ator, evento, antes e depois. */
function roleListEntry(event: EventDto, change: EventRoleListChange, actor: TimelineActor): TimelineEntry {
  const base = { actor, target: { name: event.name, id: event.id }, recordId: event.id };
  if (change.kind === "added")
    return {
      ...base,
      action: "event.role_added",
      summary: `Role adicionada: ${event.name} · ${change.name}`,
      details: [
        { name: "Antes", value: "não existia" },
        { name: "Depois", value: `${change.name} · ${change.slots} ${change.slots === 1 ? "vaga" : "vagas"} · prêmio ${formatAmount(change.buffunfaValue, "buffunfa")}` },
      ],
    };
  if (change.kind === "renamed")
    return {
      ...base,
      action: "event.role_renamed",
      summary: `Role renomeada: ${event.name} · ${change.before} → ${change.after}`,
      details: [
        { name: "Antes", value: change.before },
        { name: "Depois", value: change.after },
        { name: "Inscrições com o nome novo", value: String(change.signupsRenamed) },
      ],
    };
  return {
    ...base,
    action: "event.role_removed",
    summary: `Role tirada: ${event.name} · ${change.name}`,
    details: [
      { name: "Antes", value: change.name },
      { name: "Depois", value: "tirada do evento" },
    ],
  };
}

/** Campos que mudaram entre o gravado antes e o gravado depois da correção (ME8). */
function diffEditableFields(before: EventEditableFields, after: EventEditableFields): EventFieldChange[] {
  const changes: EventFieldChange[] = [];
  if (before.name !== after.name) changes.push({ field: "name", from: before.name, to: after.name });
  if (before.description !== after.description) changes.push({ field: "description", from: before.description, to: after.description });
  if (before.entryFee !== after.entryFee) changes.push({ field: "entryFee", from: before.entryFee.toString(), to: after.entryFee.toString() });
  // Horário compara por instante: dois `Date` com o mesmo valor não são o mesmo objeto.
  if (before.startsAt?.getTime() !== after.startsAt?.getTime()) changes.push({ field: "startsAt", from: instantText(before.startsAt), to: instantText(after.startsAt) });
  if (before.signupsCloseAt?.getTime() !== after.signupsCloseAt?.getTime())
    changes.push({ field: "signupsCloseAt", from: instantText(before.signupsCloseAt), to: instantText(after.signupsCloseAt) });
  return changes;
}

const instantText = (date: Date | null): string | null => date?.toISOString() ?? null;

/** Registro da reabertura (TASK-094): estado, fechamento antes e depois, início se mudou, quem subiu da espera. */
function reopenEntry(result: Extract<ReopenEventResult, { ok: true }>, actor: TimelineActor, promotedNames: string[]): TimelineEntry {
  const { event, before, after } = result;
  const details = [{ name: "Estado", value: "fechado → aberto" }];
  // Só os horários que mudaram nesta chamada: o que ficou como estava não é novidade para quem lê.
  if (before.startsAt?.getTime() !== after.startsAt?.getTime()) details.push({ name: "Início", value: `${showInstant(before.startsAt)} → ${showInstant(after.startsAt)}` });
  if (before.signupsCloseAt?.getTime() !== after.signupsCloseAt?.getTime())
    details.push({ name: "Fechamento das inscrições", value: `${showInstant(before.signupsCloseAt)} → ${showInstant(after.signupsCloseAt)}` });
  details.push({ name: "Promovidos da espera", value: promotedNames.length === 0 ? "ninguém" : String(promotedNames.length) });
  return {
    action: "event.signups_reopened",
    summary: `Inscrições reabertas: ${event.name}`,
    actor,
    target: { name: event.name, id: event.id },
    recordId: event.id,
    details,
    ...(promotedNames.length > 0 ? { list: { title: "Promovidos da espera", items: promotedNames } } : {}),
  };
}

const showInstant = (date: Date | null): string => (date ? formatBrasilia(date) : "sem horário");

/** Registro da timeline para um campo corrigido: antes, depois e o evento (ME8, AC#5). */
function editEntry(event: EventDto, change: EventFieldChange, actor: TimelineActor): TimelineEntry {
  const meta = EDIT_FIELDS[change.field];
  return {
    action: meta.action,
    summary: `Evento editado (${meta.label.toLowerCase()}): ${event.name}`,
    actor,
    target: { name: event.name, id: event.id },
    recordId: event.id,
    details: [
      { name: "Antes", value: showEditValue(change.field, change.from) },
      { name: "Depois", value: showEditValue(change.field, change.to) },
    ],
  };
}

function showEditValue(field: keyof EventEditableFields, value: string | null): string {
  if (field === "entryFee") return formatAmount(BigInt(value ?? "0"), "buffunfa");
  if (field === "startsAt" || field === "signupsCloseAt") return value ? formatBrasilia(new Date(value)) : "sem horário";
  return value ?? "(vazio)";
}
