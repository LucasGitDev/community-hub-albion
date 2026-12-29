import { randomInt } from "node:crypto";
import {
  canTransition,
  ENTRY_FEE_REFUND_REASONS,
  EVENT_CODE_DENYLIST,
  EVENT_CODE_SPACE,
  eventCodeFromIndex,
  type EventDto,
  type EventListQuery,
  type EventOwnerChangeDto,
  type EventRoleSlotDto,
  type EventFee,
  scheduleEditable,
  signupsCloseAfterStart,
  type EventStatus,
} from "@albion-hub/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import { refundAllEventEntryFees, refundEventEntryFees, type EntryFeeRefund } from "./entry-fee-repo.js";
import { memberNick } from "./member-nick.js";
import { eventOwnerHistory, eventRoleSlots, eventSignups, eventTemplateRoles, eventTemplates, eventRoles as eventRolesCatalog, events, users } from "./schema.js";

/** `users` entra duas vezes na mesma consulta (owner do evento e, no futuro, quem transferiu): precisa de apelido. */
const owner = alias(users, "event_owner");

/** Coluna de carimbo que cada estado preenche ao ser alcançado (TASK-021, Q26). */
const STAMP: Record<EventStatus, "openedAt" | "closedAt" | "startedAt" | "finishedAt" | "cancelledAt" | "archivedAt" | null> = {
  draft: null,
  open: "openedAt",
  closed: "closedAt",
  running: "startedAt",
  finished: "finishedAt",
  cancelled: "cancelledAt",
  archived: "archivedAt",
};

export interface CreateEventInput {
  templateId: string;
  name: string;
  description: string | null;
  startsAt: Date | null;
  signupsCloseAt: Date | null;
  /** Quem vira owner (Q21) — normalmente o caller que criou. */
  ownerUserId: string;
  createdBy: string;
}

/** Sorteios antes de desistir: com 25.600 códigos, esgotar isso significa que o espaço está no fim. */
export const EVENT_CODE_ATTEMPTS = 20;

export interface CreateEventOptions {
  /** Injetável para os testes forçarem colisão. */
  generateCode?: () => string;
}

function randomEventCode(): string {
  let code: string;
  do code = eventCodeFromIndex(randomInt(EVENT_CODE_SPACE));
  while (EVENT_CODE_DENYLIST.includes(code));
  return code;
}

export type CreateEventResult = { ok: true; event: EventDto } | { ok: false; reason: "unknown_template" | "inactive_template" };
export type EventTransitionResult =
  /** `refunds`: a taxa devolvida em lote por esta transição (cancelar ou iniciar); vazia nas outras. */
  | { ok: true; event: EventDto; from: EventStatus; refunds: EntryFeeRefund[] }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid"; from: EventStatus }
  /** Uma precondição de negócio recusou a transição; `message` é a frase PT-BR que o usuário lê. */
  | { ok: false; reason: "blocked"; from: EventStatus; message: string };
export type TransferEventOwnerResult = { ok: true; event: EventDto; from: string } | { ok: false; reason: "not_found" | "unknown_user" | "same_owner" | "terminal" };

/** Transação do drizzle, para quem precisa ler o banco dentro da mesma trava do evento. */
export type EventTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Regra de negócio consultada **dentro** da transação, depois do `for update` e depois da máquina de
 * estados: devolve a frase PT-BR que recusa a transição, ou `null` para deixar passar.
 *
 * Existe para o arquivamento (TASK-044, AC#4): arquivar exige que não haja loot split em rascunho.
 * Rodar aqui, com o evento travado, é o que impede a corrida "conferi que não havia split e, entre a
 * conferência e o update, alguém criou um". Os splits só nascem na F5 (TASK-027/028), então o default
 * do servidor é "não há split pendente" e a F5 pluga a consulta real sem tocar neste arquivo.
 */
export type EventTransitionPrecondition = (tx: EventTx, ctx: { eventId: string; from: EventStatus; to: EventStatus }) => Promise<string | null>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

async function loadEvents(db: Database, ids?: string[], filters: EventListQuery = {}): Promise<EventDto[]> {
  const where = [
    ...(ids ? [inArray(events.id, ids)] : []),
    ...(filters.status ? [inArray(events.status, filters.status)] : []),
    ...(filters.ownerUserId ? [eq(events.ownerUserId, filters.ownerUserId)] : []),
    ...(filters.templateId ? [eq(events.templateId, filters.templateId)] : []),
  ];
  const rows = await db
    .select({ event: events, templateName: eventTemplates.name, ownerNick: memberNick(owner) })
    .from(events)
    .leftJoin(eventTemplates, eq(eventTemplates.id, events.templateId))
    .leftJoin(owner, eq(owner.id, events.ownerUserId))
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(events.createdAt));
  if (rows.length === 0) return [];
  // A descrição vem do catálogo ao vivo (TASK-039), não da vaga: corrigir a descrição alcança evento
  // já aberto. O join é `left` porque `role_id` vira null quando a role sai do catálogo — o nome
  // congelado na vaga é que segura a exibição nesse caso.
  const slots = await db
    .select({ slot: eventRoleSlots, description: eventRolesCatalog.description })
    .from(eventRoleSlots)
    .leftJoin(eventRolesCatalog, eq(eventRolesCatalog.id, eventRoleSlots.roleId))
    // Role tirada do evento (TASK-092) sai da lista viva; o histórico dela fica nas inscrições canceladas.
    .where(and(inArray(eventRoleSlots.eventId, rows.map((r) => r.event.id)), isNull(eventRoleSlots.removedAt)))
    .orderBy(asc(eventRoleSlots.sortOrder));
  return rows.map(({ event: e, templateName, ownerNick }) => {
    const own: EventRoleSlotDto[] = slots
      .filter((s) => s.slot.eventId === e.id)
      .map(({ slot, description }) => ({
        id: slot.id,
        roleId: slot.roleId,
        name: slot.name,
        description,
        slots: slot.slots,
        buffunfaMin: slot.buffunfaMin.toString(),
        buffunfaMax: slot.buffunfaMax.toString(),
        buffunfaValue: slot.buffunfaValue.toString(),
      }));
    return {
      id: e.id,
      code: e.code,
      templateId: e.templateId,
      templateName,
      name: e.name,
      description: e.description,
      status: e.status,
      ownerUserId: e.ownerUserId,
      ownerNick,
      createdByUserId: e.createdBy,
      voiceChannelId: e.voiceChannelId,
      presenceChannelId: e.presenceChannelId,
      fee: { type: e.feeType, value: e.feeValue.toString() },
      entryFee: e.entryFee.toString(),
      discordMessageId: e.discordMessageId,
      startsAt: iso(e.startsAt),
      signupsCloseAt: iso(e.signupsCloseAt),
      openedAt: iso(e.openedAt),
      closedAt: iso(e.closedAt),
      startedAt: iso(e.startedAt),
      finishedAt: iso(e.finishedAt),
      cancelledAt: iso(e.cancelledAt),
      archivedAt: iso(e.archivedAt),
      buffunfaPaidAt: iso(e.buffunfaPaidAt),
      cancelReason: e.cancelReason,
      roles: own,
      totalSlots: own.reduce((sum, r) => sum + r.slots, 0),
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
    };
  });
}

export async function getEvent(db: Database, id: string): Promise<EventDto | null> {
  return (await loadEvents(db, [id]))[0] ?? null;
}

/**
 * Evento **em andamento** dono deste canal de voz (TASK-086). É como o bot descobre, a partir de uma
 * entrada na voz, se aquele canal é a call de um evento. Evento que ainda não começou não tem canal e
 * evento finalizado já teve o `voice_channel_id` limpo, então o filtro por `running` é cinto sobre
 * suspensório: garante que ninguém seja perguntado fora da janela do evento.
 */
export async function findRunningEventByVoiceChannelId(db: Database, channelId: string): Promise<EventDto | null> {
  const [row] = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.voiceChannelId, channelId), eq(events.status, "running")))
    .limit(1);
  return row ? getEvent(db, row.id) : null;
}

/** Eventos mais recentes primeiro, com filtros opcionais de estado, owner e template. */
export function listEvents(db: Database, filters: EventListQuery = {}): Promise<EventDto[]> {
  return loadEvents(db, undefined, filters);
}

/**
 * Cria o evento em `draft` copiando roles e vagas do template (snapshot, AC#1) e grava a primeira
 * linha do histórico de owner. Template inativo é recusado: não dá para abrir evento de conteúdo aposentado.
 */
export async function createEvent(db: Database, input: CreateEventInput, options: CreateEventOptions = {}): Promise<CreateEventResult> {
  const generateCode = options.generateCode ?? randomEventCode;
  const { templateId, ownerUserId, createdBy, ...fields } = input;
  const created = await db.transaction(async (tx) => {
    const [template] = await tx
      .select({ active: eventTemplates.active, feeType: eventTemplates.defaultFeeType, feeValue: eventTemplates.defaultFeeValue, entryFee: eventTemplates.defaultEntryFee })
      .from(eventTemplates)
      .where(eq(eventTemplates.id, templateId));
    if (!template) return { ok: false as const, reason: "unknown_template" as const };
    if (!template.active) return { ok: false as const, reason: "inactive_template" as const };
    const templateRoles = await tx
      .select({
        roleId: eventTemplateRoles.roleId,
        name: eventRolesCatalog.name,
        slots: eventTemplateRoles.slots,
        buffunfaMin: eventTemplateRoles.buffunfaMin,
        buffunfaMax: eventTemplateRoles.buffunfaMax,
      })
      .from(eventTemplateRoles)
      .innerJoin(eventRolesCatalog, eq(eventRolesCatalog.id, eventTemplateRoles.roleId))
      .where(eq(eventTemplateRoles.templateId, templateId))
      .orderBy(asc(eventTemplateRoles.sortOrder));
    // Taxa herdada do template (TASK-027): é uma **cópia**, não uma referência. Mexer no default do
    // template depois não muda a taxa de um evento já criado — o caller combinou uma taxa com a galera.
    // A taxa de entrada também é **cópia** (TASK-058): o template só dá o ponto de partida, e daí em
    // diante quem mexe nela é o caller deste evento, até as inscrições fecharem.
    const values = { ...fields, templateId, ownerUserId, createdBy, feeType: template.feeType, feeValue: template.feeValue, entryFee: template.entryFee };
    // Código repetido não vira erro (`do nothing`), então a transação segue viva para o próximo sorteio.
    let eventId: string | undefined;
    for (let attempt = 0; !eventId && attempt < EVENT_CODE_ATTEMPTS; attempt += 1) {
      const [row] = await tx
        .insert(events)
        .values({ ...values, code: generateCode() })
        .onConflictDoNothing({ target: events.code })
        .returning({ id: events.id });
      eventId = row?.id;
    }
    if (!eventId) throw new Error(`Não consegui sortear um código livre para o evento em ${EVENT_CODE_ATTEMPTS} tentativas.`);
    if (templateRoles.length > 0)
      await tx.insert(eventRoleSlots).values(
        // A faixa de Buffunfa é copiada junto com as vagas, e o valor nasce no **mínimo** dela
        // (TASK-057, F6-8): subir para preencher vaga escassa é decisão do caller, não default.
        templateRoles.map((r, i) => ({
          eventId,
          roleId: r.roleId,
          name: r.name,
          slots: r.slots,
          sortOrder: i,
          buffunfaMin: r.buffunfaMin,
          buffunfaMax: r.buffunfaMax,
          buffunfaValue: r.buffunfaMin,
        })),
      );
    await tx.insert(eventOwnerHistory).values({ eventId, fromUserId: null, toUserId: ownerUserId, changedBy: createdBy });
    return { ok: true as const, eventId };
  });
  if (!created.ok) return created;
  return { ok: true, event: (await getEvent(db, created.eventId))! };
}

export interface ApplyEventTransitionOptions {
  at?: Date;
  /** Só faz sentido em `cancelled` (TASK-025): o texto que o inscrito lê no embed e no painel. */
  reason?: string | null;
  /** Precondição de negócio avaliada dentro da transação, com o evento já travado (TASK-044, AC#4). */
  precondition?: EventTransitionPrecondition;
}

/**
 * Aplica uma transição validada pela máquina compartilhada, dentro de uma transação com `for update`:
 * dois cliques simultâneos em "iniciar" não geram dois starts — o segundo lê o estado já novo e cai em `invalid`.
 *
 * Cancelar (TASK-025, AC#1) cancela **na mesma transação** toda inscrição ativa (confirmada e em espera):
 * o evento nunca fica cancelado com gente ainda marcada como confirmada, nem por um instante. Fora dessa
 * transação, um erro no meio deixaria metade da lista viva num evento que não existe mais.
 */
export async function applyEventTransition(db: Database, id: string, to: EventStatus, options: ApplyEventTransitionOptions = {}): Promise<EventTransitionResult> {
  const at = options.at ?? new Date();
  const reason = to === "cancelled" ? (options.reason?.trim() || null) : null;
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select({ status: events.status, closedAt: events.closedAt }).from(events).where(eq(events.id, id)).for("update");
    if (!current) return { ok: false as const, reason: "not_found" as const };
    const from = current.status;
    if (!canTransition(from, to)) return { ok: false as const, reason: "invalid" as const, from };
    const blocked = options.precondition ? await options.precondition(tx, { eventId: id, from, to }) : null;
    if (blocked) return { ok: false as const, reason: "blocked" as const, from, message: blocked };
    const stamp = STAMP[to];
    await tx
      .update(events)
      .set({
        status: to,
        updatedAt: at,
        ...(stamp ? { [stamp]: at } : {}),
        // Q26: o start fecha a inscrição, mesmo vindo direto de `open`.
        ...(to === "running" && !current.closedAt ? { closedAt: at } : {}),
        ...(to === "cancelled" ? { cancelReason: reason } : {}),
      })
      .where(eq(events.id, id));
    // Estornos desta transição: saem na resposta para quem publica o lote depois do commit, sem reler o ledger.
    let refunds: EntryFeeRefund[] = [];
    if (to === "cancelled") {
      // Devolve a taxa de entrada a **todos** (F6-14), inclusive a de quem foi tirado no meio: o cancelamento
      // olha as cobranças do evento, não só as linhas ativas, e cada lançamento volta uma vez só. Feito antes
      // do update, na mesma transação. Estorno apontando para a cobrança original.
      refunds = (await refundAllEventEntryFees(tx, id, ENTRY_FEE_REFUND_REASONS.cancelled)).refunds;
      await tx
        .update(eventSignups)
        .set({ status: "cancelled", position: 0, updatedAt: at })
        .where(and(eq(eventSignups.eventId, id), inArray(eventSignups.status, ["confirmed", "waitlist"])));
    }
    // O evento começou: quem ficou na espera não jogou, e cobrar por uma vaga que nunca existiu seria
    // punir quem se inscreveu cedo. Confirmado que desistiu tarde demais **não** recebe nada: era a
    // vaga dele (F6-13). Decisão da TASK-058 além do doc-005.
    if (to === "running") refunds = (await refundEventEntryFees(tx, id, ["waitlist"], ENTRY_FEE_REFUND_REASONS.waitlisted)).refunds;
    return { ok: true as const, from, refunds };
  });
  if (!result.ok) return result;
  return { ok: true, event: (await getEvent(db, id))!, from: result.from, refunds: result.refunds };
}

/**
 * Fecha a inscrição dos eventos `open` cujo `signups_close_at` já passou (AC#5). Idempotente: o próprio
 * filtro por estado faz a segunda passada não achar nada. Devolve os eventos fechados para quem quiser notificar.
 *
 * O `UPDATE` é uma instrução só, e o Postgres reavalia o `WHERE` sobre a versão mais nova da linha quando
 * ela estava travada por outra transação. Assim um tick que leu o horário antigo não fecha com base nele
 * se a edição (ou a reabertura) gravou um horário novo ou mudou o estado enquanto o tick esperava (TASK-094).
 */
export async function closeDueEvents(db: Database, now: Date): Promise<EventDto[]> {
  const closed = await db
    .update(events)
    .set({ status: "closed", closedAt: now, updatedAt: now })
    .where(and(eq(events.status, "open"), isNotNull(events.signupsCloseAt), lte(events.signupsCloseAt, now)))
    .returning({ id: events.id });
  if (closed.length === 0) return [];
  return loadEvents(db, closed.map((e) => e.id));
}

/** Troca o owner (Q21, AC#4) gravando o histórico na mesma transação. Cancelado ou arquivado não troca de dono. */
export async function transferEventOwner(db: Database, eventId: string, toUserId: string, changedBy: string): Promise<TransferEventOwnerResult> {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select({ ownerUserId: events.ownerUserId, status: events.status }).from(events).where(eq(events.id, eventId)).for("update");
    if (!current) return { ok: false as const, reason: "not_found" as const };
    // `finished` ficou de fora (TASK-044): a taxa e as sobras vão para o owner, e o acerto acontece
    // depois do jogo — trocar o dono errado precisa continuar possível até o evento ser arquivado.
    if (current.status === "cancelled" || current.status === "archived") return { ok: false as const, reason: "terminal" as const };
    if (current.ownerUserId === toUserId) return { ok: false as const, reason: "same_owner" as const };
    const [target] = await tx.select({ id: users.id }).from(users).where(eq(users.id, toUserId));
    if (!target) return { ok: false as const, reason: "unknown_user" as const };
    const now = new Date();
    await tx.update(events).set({ ownerUserId: toUserId, updatedAt: now }).where(eq(events.id, eventId));
    await tx.insert(eventOwnerHistory).values({ eventId, fromUserId: current.ownerUserId, toUserId, changedBy, changedAt: now });
    return { ok: true as const, from: current.ownerUserId };
  });
  if (!result.ok) return result;
  return { ok: true, event: (await getEvent(db, eventId))!, from: result.from };
}

/** Histórico de owners em ordem cronológica; a primeira linha é a criação (from null). */
export async function listEventOwnerHistory(db: Database, eventId: string): Promise<EventOwnerChangeDto[]> {
  const rows = await db.select().from(eventOwnerHistory).where(eq(eventOwnerHistory.eventId, eventId)).orderBy(asc(eventOwnerHistory.changedAt));
  return rows.map((r) => ({ fromUserId: r.fromUserId, toUserId: r.toUserId, changedByUserId: r.changedBy, changedAt: r.changedAt.toISOString() }));
}

/**
 * Guarda (ou limpa) o canal de voz do evento (TASK-024, Q28). Escrita fora da transição de estado de
 * propósito: o canal é efeito colateral no Discord, então falhar aqui nunca desfaz o start já gravado.
 */
export async function setEventVoiceChannelId(db: Database, eventId: string, channelId: string | null): Promise<void> {
  await db
    .update(events)
    .set({
      voiceChannelId: channelId,
      // `presence_channel_id` guarda o primeiro canal e nunca é limpo (TASK-027, Q6): o finish apaga o
      // canal e zera `voice_channel_id`, mas o split nasce depois disso e precisa saber onde medir a presença.
      ...(channelId === null ? {} : { presenceChannelId: sql`coalesce(${events.presenceChannelId}, ${channelId})` }),
    })
    .where(eq(events.id, eventId));
}

/**
 * Taxa do evento (TASK-027). Editável até o arquivamento (Q26); quem barra evento arquivado é o
 * `assertEventEditable` do server, antes de chegar aqui. Não mexe em split já rascunhado: o split
 * congela a taxa vigente no momento em que foi criado.
 */
export async function setEventFee(db: Database, eventId: string, fee: EventFee): Promise<EventDto | null> {
  const [row] = await db
    .update(events)
    .set({ feeType: fee.type, feeValue: fee.value, updatedAt: new Date() })
    .where(eq(events.id, eventId))
    .returning({ id: events.id });
  return row ? getEvent(db, row.id) : null;
}

/**
 * Taxa de entrada do evento (TASK-058). Quem barra o estado errado é o serviço, com `entryFeeEditable`:
 * a partir de `closed` a lista já foi formada e cobrada, e um preço novo valeria para quem pagou o antigo.
 * Não mexe em cobrança nenhuma já feita — o ledger não reescreve o passado.
 */
export async function setEventEntryFee(db: Database, eventId: string, entryFee: bigint): Promise<EventDto | null> {
  return (await changeEventEntryFee(db, eventId, entryFee))?.event ?? null;
}

/** Campos que a correção manual mexe, como o banco os guarda (ME8: antes e depois saem daqui). */
export interface EventEditableFields {
  name: string;
  description: string | null;
  entryFee: bigint;
  /** Horário de início e de fechamento (TASK-094, ME7): mudam por `changeEventSchedule`, não pelo nome. */
  startsAt: Date | null;
  signupsCloseAt: Date | null;
}

/** Resultado de uma correção: os campos antes e depois, lidos na mesma trava da gravação, e o evento já relido. */
export interface EventEditResult {
  before: EventEditableFields;
  after: EventEditableFields;
  event: EventDto;
}

const EDITABLE_COLUMNS = {
  name: events.name,
  description: events.description,
  entryFee: events.entryFee,
  startsAt: events.startsAt,
  signupsCloseAt: events.signupsCloseAt,
} as const;

/**
 * Trava a linha, lê os campos editáveis, grava e devolve antes e depois **na mesma transação** (ME8):
 * quem publica a mudança depois do commit compara o que estava gravado de fato, não o que o
 * controller viu antes da trava.
 */
async function editEventFields(db: Database, eventId: string, set: Partial<typeof events.$inferInsert>): Promise<EventEditResult | null> {
  const outcome = await db.transaction(async (tx) => {
    const [before] = await tx.select(EDITABLE_COLUMNS).from(events).where(eq(events.id, eventId)).for("update");
    if (!before) return null;
    const [after] = await tx
      .update(events)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(events.id, eventId))
      .returning(EDITABLE_COLUMNS);
    return { before, after: after! };
  });
  if (!outcome) return null;
  const event = await getEvent(db, eventId);
  return event ? { ...outcome, event } : null;
}

/** Taxa de entrada com antes e depois (ME8). Mesma regra de `setEventEntryFee`, que é este sem o resultado. */
export function changeEventEntryFee(db: Database, eventId: string, entryFee: bigint): Promise<EventEditResult | null> {
  return editEventFields(db, eventId, { entryFee });
}

/**
 * Corrige os dados do evento (TASK-029, AC#2): nome e descrição, e nada mais.
 *
 * Só esses dois porque são os únicos que o caller precisa arrumar depois do jogo; template, roles e
 * horários são o registro do que aconteceu. Quem barra evento arquivado é o `assertEventEditable` do
 * server, antes de chegar aqui, pelo mesmo caminho da taxa.
 */
export async function updateEventDetails(db: Database, eventId: string, fields: { name: string; description: string | null }): Promise<EventDto | null> {
  return (await changeEventDetails(db, eventId, fields))?.event ?? null;
}

/** Nome e descrição com antes e depois (ME8). `updateEventDetails` é este sem o resultado. */
export function changeEventDetails(db: Database, eventId: string, fields: { name: string; description: string | null }): Promise<EventEditResult | null> {
  return editEventFields(db, eventId, { name: fields.name, description: fields.description });
}

/** Entrada de horário de uma edição: ausente = não mexe, `null` = limpa, data = troca (ME7). */
export interface EventScheduleChangeInput {
  startsAt?: Date | null;
  signupsCloseAt?: Date | null;
}

export type ChangeEventScheduleResult =
  | { ok: true; edit: EventEditResult }
  | { ok: false; reason: "not_found" }
  /** Evento já começou (ou foi cancelado/arquivado): o horário não muda mais. */
  | { ok: false; reason: "not_editable"; status: EventStatus }
  /** Fechamento depois do início, conferido com os dois valores que ficarão gravados. */
  | { ok: false; reason: "order" };

/**
 * Muda início e/ou fechamento das inscrições (TASK-094, ME7), com antes e depois na mesma transação (ME8).
 *
 * Trava a linha, confere o estado (`scheduleEditable`) e a ordem **com o horário que ficará gravado**: se
 * só um campo vem, o outro é o que está no banco agora, lido sob a trava. Por isso duas edições juntas não
 * deixam o fechamento depois do início. O estado não muda aqui; antecipar o fechamento para um horário já
 * passado não fecha na hora: o agendador fecha no próximo tick, do mesmo jeito que fecharia na criação.
 */
export async function changeEventSchedule(db: Database, eventId: string, input: EventScheduleChangeInput): Promise<ChangeEventScheduleResult> {
  const outcome = await db.transaction(async (tx) => {
    const [current] = await tx.select({ ...EDITABLE_COLUMNS, status: events.status }).from(events).where(eq(events.id, eventId)).for("update");
    if (!current) return { ok: false as const, reason: "not_found" as const };
    if (!scheduleEditable(current.status)) return { ok: false as const, reason: "not_editable" as const, status: current.status };
    const startsAt = input.startsAt !== undefined ? input.startsAt : current.startsAt;
    const signupsCloseAt = input.signupsCloseAt !== undefined ? input.signupsCloseAt : current.signupsCloseAt;
    if (signupsCloseAfterStart(startsAt, signupsCloseAt)) return { ok: false as const, reason: "order" as const };
    const [after] = await tx
      .update(events)
      .set({
        ...(input.startsAt !== undefined ? { startsAt } : {}),
        ...(input.signupsCloseAt !== undefined ? { signupsCloseAt } : {}),
        updatedAt: new Date(),
      })
      .where(eq(events.id, eventId))
      .returning(EDITABLE_COLUMNS);
    const before = { name: current.name, description: current.description, entryFee: current.entryFee, startsAt: current.startsAt, signupsCloseAt: current.signupsCloseAt };
    return { ok: true as const, before, after: after! };
  });
  if (!outcome.ok) return outcome;
  const event = await getEvent(db, eventId);
  return { ok: true, edit: { before: outcome.before, after: outcome.after, event: event! } };
}

/** Guarda a mensagem do embed de inscrição no canal de eventos (TASK-022). */
export async function setEventDiscordMessageId(db: Database, eventId: string, messageId: string | null): Promise<void> {
  await db.update(events).set({ discordMessageId: messageId }).where(eq(events.id, eventId));
}

/**
 * Só o seam de dev (e2e, com AUTH_DEV_LOGIN): põe o canal de voz no evento como o bot faz no início, sem
 * bot. Quem chama em produção não existe: o canal nasce no fluxo de início, nunca aqui.
 */
export async function setEventVoiceChannelForDev(db: Database, eventId: string, channelId: string): Promise<void> {
  await db.update(events).set({ voiceChannelId: channelId }).where(eq(events.id, eventId));
}
