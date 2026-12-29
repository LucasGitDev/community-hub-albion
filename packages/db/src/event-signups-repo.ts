import { ACTIVE_EVENT_SIGNUP_STATUSES, ADD_CANDIDATES_LIMIT, ENTRY_FEE_REFUND_REASONS, escapeLike, type EventSignupCandidateDto, NO_ENTRY_FEE, roleSlotsEditable, signupsCloseAfterStart, type EventDto, type EventMemberDto, type EventOccupancyDto, type EventSignupDto, type EventSignupStatus, type EventStatus } from "@albion-hub/shared";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, max, ne, notInArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { refundEntryFee } from "./entry-fee-repo.js";
import { spendCurrencyTx } from "./ledger-repo.js";
import { getEvent } from "./events-repo.js";
import { memberNick } from "./member-nick.js";
import { eventRoleSlots, eventSignups, events, ledgerEntries, users, voiceSessions } from "./schema.js";

/**
 * Inscrição por role com lista de espera (TASK-022, Q27).
 *
 * Toda escrita roda numa transação que começa travando a linha do evento (`select ... for update`),
 * como as transições da TASK-021. Isso serializa a disputa pela última vaga: dois cliques simultâneos
 * na mesma role viram um confirmado e um na espera, nunca dois confirmados. O custo é baixo (a contenção
 * é por evento) e evita ter que travar cada vaga separadamente e ainda assim ordenar a espera.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const toDto = (row: typeof eventSignups.$inferSelect): EventSignupDto => ({
  id: row.id,
  eventId: row.eventId,
  userId: row.userId,
  slotId: row.slotId,
  roleName: row.roleName,
  status: row.status,
  position: row.position,
  decidedByUserId: row.decidedBy,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export interface EventSignupChange {
  signup: EventSignupDto;
  /** Quem subiu da espera porque uma vaga confirmada foi liberada (regra de promoção). */
  promoted: EventSignupDto | null;
}

export type JoinEventRoleResult =
  /** `charged` é a taxa debitada agora; null quando o evento é gratuito ou quando foi só troca de role. */
  | ({ ok: true; charged: bigint | null } & EventSignupChange)
  | { ok: false; reason: "not_found" | "unknown_role" | "already_in_role" }
  | { ok: false; reason: "not_open"; status: EventStatus }
  /** Taxa de entrada maior que o saldo em Buffunfa (AC#2). Leva os dois números para a mensagem dizer o que falta. */
  | { ok: false; reason: "insufficient_funds"; fee: bigint; balance: bigint };

export type LeaveEventResult =
  | ({ ok: true; refunded: bigint | null } & EventSignupChange)
  | { ok: false; reason: "not_found" | "not_signed_up" }
  | { ok: false; reason: "not_open"; status: EventStatus };

/** O que a inscrição era antes da mudança: a timeline mostra o antes e o depois (TASK-093). */
export interface SignupPrevious {
  roleName: string;
  status: EventSignupStatus;
  position: number;
}

export type MoveEventSignupResult =
  /** `charged` é a taxa cobrada de novo no aceite da espera com o evento em andamento; null nos outros casos. */
  | ({ ok: true; previous: SignupPrevious; charged: bigint | null; eventStatus: EventStatus } & EventSignupChange)
  | { ok: false; reason: "not_found" | "unknown_role" | "not_signed_up" | "already_there" | "role_full" }
  | { ok: false; reason: "closed_event"; status: EventStatus }
  /** Confirmado não volta para a espera com o evento em andamento: espera não existe mais ali (TASK-093, item 3). */
  | { ok: false; reason: "waitlist_while_running" }
  /** Taxa do aceite maior que o saldo. Só o número da taxa sai; o saldo fica no banco. */
  | { ok: false; reason: "insufficient_funds"; fee: bigint; balance: bigint };

export type RemoveEventSignupResult =
  | { ok: true; signup: EventSignupDto; previous: SignupPrevious }
  | { ok: false; reason: "not_found" | "not_signed_up" }
  | { ok: false; reason: "not_running"; status: EventStatus };

/**
 * Estados em que o caller/owner mexe na lista (AC#4). Com `running` (TASK-093) a mudança é outra: não há
 * espera, a troca não cobra e quem é aceito da espera paga de novo. Ver `moveEventSignup`.
 */
const EDITABLE_BY_STAFF: readonly EventStatus[] = ["open", "closed", "running"];

/** Trava a linha do evento e devolve o que a inscrição precisa decidir: estado, nome e taxa de entrada. */
async function lockEvent(tx: Tx, eventId: string): Promise<{ status: EventStatus; name: string; entryFee: bigint } | null> {
  const [row] = await tx.select({ status: events.status, name: events.name, entryFee: events.entryFee }).from(events).where(eq(events.id, eventId)).for("update");
  return row ?? null;
}

/**
 * Role viva do evento. Chamada **depois** de `lockEvent`: a remoção (TASK-092) trava o mesmo evento, então
 * ler `removed_at` aqui pega a versão final. Role tirada cai em `unknown_role`, como a que não existe.
 */
async function findSlot(tx: Tx, eventId: string, slotId: string) {
  const [slot] = await tx
    .select({ id: eventRoleSlots.id, name: eventRoleSlots.name, slots: eventRoleSlots.slots })
    .from(eventRoleSlots)
    .where(and(eq(eventRoleSlots.id, slotId), eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)));
  return slot ?? null;
}

async function findActiveSignup(tx: Tx, eventId: string, userId: string) {
  const [row] = await tx
    .select()
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.userId, userId), inArray(eventSignups.status, ["confirmed", "waitlist"])));
  return row ?? null;
}

async function confirmedCount(tx: Tx, slotId: string): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(eventSignups)
    .where(and(eq(eventSignups.slotId, slotId), eq(eventSignups.status, "confirmed")));
  return row?.total ?? 0;
}

/**
 * Próxima posição da espera daquela role: fim da fila de **quem está esperando agora** (TASK-066).
 * Olhar todas as linhas da vaga contava cancelados e confirmados (que têm `position 0`) e transformava
 * a posição num contador que nunca reaproveitava número — a fila ficava com buraco permanente.
 */
async function nextWaitlistPosition(tx: Tx, slotId: string): Promise<number> {
  const [row] = await tx
    .select({ top: max(eventSignups.position) })
    .from(eventSignups)
    .where(and(eq(eventSignups.slotId, slotId), eq(eventSignups.status, "waitlist")));
  return (row?.top ?? 0) + 1;
}

/**
 * Renumera a espera daquela role para 1..N (TASK-066). É o que fecha o buraco que sobra quando alguém
 * sai ou é promovido: a posição guardada é a posição real da fila, então a API, o embed e o painel
 * mostram o mesmo número sem camada de exibição por cima.
 *
 * A nova ordem é a ordem antiga (`position`, desempate por `created_at`), então renumerar **nunca**
 * embaralha quem já estava esperando: só tira os buracos. Só escreve nas linhas que mudaram de número,
 * para não carimbar `updated_at` em quem ficou no mesmo lugar.
 */
async function resequenceWaitlist(tx: Tx, slotId: string, at: Date): Promise<void> {
  await tx.execute(sql`
    update ${eventSignups} as s
    set position = r.rn, updated_at = ${at.toISOString()}::timestamptz
    from (
      select id, row_number() over (order by position, created_at, id) as rn
      from ${eventSignups}
      where slot_id = ${slotId} and status = 'waitlist'
    ) as r
    where s.id = r.id and s.position <> r.rn
  `);
}

/** Renumera as vagas mexidas pela operação (a de origem e a de destino são a mesma com frequência). */
async function resequenceSlots(tx: Tx, slotIds: readonly string[], at: Date): Promise<void> {
  for (const slotId of new Set(slotIds)) await resequenceWaitlist(tx, slotId, at);
}

/** Relê a inscrição depois da renumeração: o DTO devolvido tem que sair com a posição final. */
async function reload(tx: Tx, id: string): Promise<EventSignupDto> {
  const [row] = await tx.select().from(eventSignups).where(eq(eventSignups.id, id));
  return toDto(row!);
}

/**
 * Regra de promoção: liberou vaga confirmada numa role, o primeiro da espera **daquela role** sobe
 * sozinho. A espera é por role (Q27), então ninguém pula para uma role onde não se inscreveu.
 */
async function promoteFirstWaiting(tx: Tx, slotId: string, at: Date, exclude: string | null = null): Promise<EventSignupDto | null> {
  const slot = await tx.select({ slots: eventRoleSlots.slots }).from(eventRoleSlots).where(eq(eventRoleSlots.id, slotId));
  const limit = slot[0]?.slots ?? 0;
  if ((await confirmedCount(tx, slotId)) >= limit) return null;
  const [next] = await tx
    .select({ id: eventSignups.id })
    .from(eventSignups)
    .where(and(eq(eventSignups.slotId, slotId), eq(eventSignups.status, "waitlist"), ...(exclude ? [ne(eventSignups.id, exclude)] : [])))
    .orderBy(asc(eventSignups.position), asc(eventSignups.createdAt))
    .limit(1);
  if (!next) return null;
  const [promoted] = await tx.update(eventSignups).set({ status: "confirmed", position: 0, updatedAt: at }).where(eq(eventSignups.id, next.id)).returning();
  return promoted ? toDto(promoted) : null;
}

async function cancel(tx: Tx, id: string, decidedBy: string | null, at: Date): Promise<void> {
  await tx.update(eventSignups).set({ status: "cancelled", position: 0, decidedBy, updatedAt: at }).where(eq(eventSignups.id, id));
}

/** Estorno gravado para esta cobrança? O índice de `reversal_of` garante que há no máximo um. */
async function isEntryReversed(tx: Tx, entryId: string): Promise<boolean> {
  const [row] = await tx.select({ id: ledgerEntries.id }).from(ledgerEntries).where(eq(ledgerEntries.reversalOf, entryId)).limit(1);
  return row !== undefined;
}

/** A pessoa tem sessão de voz aberta agora no canal dado? `null` (evento sem canal) nunca tem ninguém. */
async function isInCall(tx: Tx, userId: string, channelId: string | null): Promise<boolean> {
  if (!channelId) return false;
  const [row] = await tx
    .select({ id: voiceSessions.id })
    .from(voiceSessions)
    .innerJoin(users, eq(users.discordId, voiceSessions.discordUserId))
    .where(and(eq(users.id, userId), eq(voiceSessions.channelId, channelId), isNull(voiceSessions.endedAt)))
    .limit(1);
  return row !== undefined;
}

/** Taxa mais recente que esta pessoa pagou neste evento, estornada ou não (TASK-093, item 4). */
async function latestFeeEntryId(tx: Tx, eventId: string, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ feeEntryId: eventSignups.feeEntryId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.userId, userId), isNotNull(eventSignups.feeEntryId)))
    .orderBy(desc(eventSignups.createdAt))
    .limit(1);
  return row?.feeEntryId ?? null;
}

type AcceptFee =
  | { ok: true; feeEntryId: string | null; charged: bigint | null }
  | { ok: false; reason: "insufficient_funds"; fee: bigint; balance: bigint }
  | { ok: false; reason: "unknown_user" };

/**
 * Taxa de quem é aceito com o evento **em andamento** (TASK-093, itens 2 e 4). Dentro da transação de
 * quem chama, com o evento já travado.
 *
 * - Se a cobrança anterior ainda **não** foi estornada, reaproveita o lançamento: cobrar de novo seria
 *   cobrar em dobro. É o caso de quem foi tirado e voltou (F6-13 não devolve).
 * - Se foi estornada (o início devolve a espera, F6-42; sair antes do início também), cobra de novo, com
 *   lançamento **novo**: a linha nova nunca aponta para o estornado.
 * - Evento sem taxa não cobra nada.
 */
async function acceptFee(
  tx: Tx,
  input: { userId: string; actorUserId: string; eventId: string; eventName: string; entryFee: bigint; previousFeeEntryId: string | null },
): Promise<AcceptFee> {
  if (input.previousFeeEntryId && !(await isEntryReversed(tx, input.previousFeeEntryId))) return { ok: true, feeEntryId: input.previousFeeEntryId, charged: null };
  if (input.entryFee <= NO_ENTRY_FEE) return { ok: true, feeEntryId: null, charged: null };
  const paid = await spendCurrencyTx(tx, {
    userId: input.userId,
    currency: "buffunfa",
    amount: input.entryFee,
    kind: "entry_fee",
    reference: { type: "event", id: input.eventId },
    // Quem aceita não é quem paga: o extrato diz quem mandou cobrar (mesma regra do aceite pelo bot).
    createdBy: input.actorUserId,
    memo: `Taxa de entrada: ${input.eventName}`,
  });
  if (paid.ok) return { ok: true, feeEntryId: paid.entry.id, charged: input.entryFee };
  if (paid.reason === "unknown_user") return { ok: false, reason: "unknown_user" };
  // Taxa é sempre positiva aqui, então o único outro motivo possível é o usuário não existir.
  if (paid.reason === "insufficient_funds") return { ok: false, reason: "insufficient_funds", fee: input.entryFee, balance: paid.balance };
  return { ok: false, reason: "unknown_user" };
}

interface InsertInput {
  eventId: string;
  userId: string;
  slot: { id: string; name: string; slots: number };
  decidedBy: string | null;
  /** `waitlist` força a espera mesmo com vaga livre (caller mandando alguém para a espera, AC#4). */
  force?: EventSignupStatus;
  /** Lançamento da taxa já paga. Trocar de role ou ser movido **carrega** a cobrança para a linha nova: a taxa é do evento, não da vaga. */
  feeEntryId?: string | null;
  /** Instante a partir do qual a presença conta (TASK-086, PE8); null é "desde o início da call". */
  presenceFrom?: Date | null;
  at: Date;
}

async function insertSignup(tx: Tx, { eventId, userId, slot, decidedBy, force, feeEntryId, presenceFrom, at }: InsertInput): Promise<EventSignupDto> {
  const confirmed = force ? force === "confirmed" : (await confirmedCount(tx, slot.id)) < slot.slots;
  const position = confirmed ? 0 : await nextWaitlistPosition(tx, slot.id);
  const [row] = await tx
    .insert(eventSignups)
    .values({
      eventId,
      userId,
      slotId: slot.id,
      roleName: slot.name,
      status: confirmed ? "confirmed" : "waitlist",
      position,
      decidedBy,
      feeEntryId: feeEntryId ?? null,
      presenceFrom: presenceFrom ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  return toDto(row!);
}

/** Inscrições do evento, confirmadas primeiro e na ordem da espera; canceladas por último (histórico). */
export async function listEventSignups(db: Database, eventId: string): Promise<EventSignupDto[]> {
  const rows = await db
    .select()
    .from(eventSignups)
    .where(eq(eventSignups.eventId, eventId))
    .orderBy(sql`case ${eventSignups.status} when 'confirmed' then 0 when 'waitlist' then 1 else 2 end`, asc(eventSignups.position), asc(eventSignups.createdAt));
  return rows.map(toDto);
}

/**
 * Ocupação de cada vaga dos eventos pedidos, contada pelo banco (TASK-023). O painel lista dezenas de
 * eventos e só precisa do número: baixar a lista de inscritos de cada um seria uma consulta por evento.
 */
export async function listEventsOccupancy(db: Database, eventIds: readonly string[]): Promise<EventOccupancyDto[]> {
  if (eventIds.length === 0) return [];
  return db
    .select({
      eventId: eventSignups.eventId,
      slotId: eventSignups.slotId,
      confirmed: count(sql`case when ${eventSignups.status} = 'confirmed' then 1 end`),
      waitlist: count(sql`case when ${eventSignups.status} = 'waitlist' then 1 end`),
    })
    .from(eventSignups)
    .where(inArray(eventSignups.eventId, [...eventIds]))
    .groupBy(eventSignups.eventId, eventSignups.slotId);
}

/** Inscrições ativas de uma pessoa nos eventos pedidos: é o "minha inscrição" destacado no painel (AC#1). */
export async function listUserEventSignups(db: Database, userId: string, eventIds: readonly string[]): Promise<EventSignupDto[]> {
  if (eventIds.length === 0) return [];
  const rows = await db
    .select()
    .from(eventSignups)
    .where(and(eq(eventSignups.userId, userId), inArray(eventSignups.eventId, [...eventIds]), inArray(eventSignups.status, [...ACTIVE_EVENT_SIGNUP_STATUSES])));
  return rows.map(toDto);
}

/** Nome de exibição dos usuários pedidos, para o painel mostrar gente e não uuid. */
export async function listMemberNicks(db: Database, userIds: readonly string[]): Promise<EventMemberDto[]> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return [];
  // `gameNick` vai junto só para a tela copiar o `/invite` com o nick aprovado; vazio conta como nulo.
  const rows = await db
    .select({ userId: users.id, nick: memberNick(users), gameNick: sql<string | null>`nullif(${users.gameNick}, '')` })
    .from(users)
    .where(inArray(users.id, unique));
  return rows.map((r) => ({ userId: r.userId, nick: r.nick ?? "Membro", gameNick: r.gameNick }));
}

/** Vaga do evento pelo id do botão: descobre a que evento ela pertence sem confiar no custom id (TASK-022). */
export async function findEventRoleSlot(db: Database, slotId: string): Promise<{ eventId: string; name: string } | null> {
  const [row] = await db.select({ eventId: eventRoleSlots.eventId, name: eventRoleSlots.name }).from(eventRoleSlots).where(eq(eventRoleSlots.id, slotId));
  return row ?? null;
}

/** Inscrito ativo com o que o embed do Discord precisa para mencionar a pessoa (TASK-022). */
export interface EventSignupMember {
  userId: string;
  discordId: string;
  gameNick: string | null;
  slotId: string;
  roleName: string;
  status: "confirmed" | "waitlist";
  position: number;
  /** Conta banida (TASK-111): banir não tira a inscrição, então quem chama decide o que fazer com ela. */
  banned: boolean;
}

/** Inscritos ativos do evento, confirmados primeiro e a espera na ordem. Canceladas ficam de fora: o embed mostra a lista de agora. */
export async function listEventSignupMembers(db: Database, eventId: string): Promise<EventSignupMember[]> {
  const rows = await db
    .select({
      userId: eventSignups.userId,
      discordId: users.discordId,
      gameNick: users.gameNick,
      slotId: eventSignups.slotId,
      roleName: eventSignups.roleName,
      status: eventSignups.status,
      position: eventSignups.position,
      banned: sql<boolean>`${users.bannedAt} is not null`,
    })
    .from(eventSignups)
    .innerJoin(users, eq(users.id, eventSignups.userId))
    .where(and(eq(eventSignups.eventId, eventId), inArray(eventSignups.status, ["confirmed", "waitlist"])))
    .orderBy(asc(eventSignups.position), asc(eventSignups.createdAt));
  return rows.filter((r): r is EventSignupMember => r.status !== "cancelled");
}

/**
 * Entra numa role (ou troca de role). Só com o evento `open` (AC#5). Role lotada vira espera (AC#2);
 * trocar de role cancela a inscrição anterior e, se ela era confirmada, promove o primeiro da espera dali (AC#3).
 */
export async function joinEventRole(db: Database, input: { eventId: string; userId: string; slotId: string; at?: Date }): Promise<JoinEventRoleResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false as const, reason: "not_found" as const };
    if (event.status !== "open") return { ok: false as const, reason: "not_open" as const, status: event.status };
    const slot = await findSlot(tx, input.eventId, input.slotId);
    if (!slot) return { ok: false as const, reason: "unknown_role" as const };
    const current = await findActiveSignup(tx, input.eventId, input.userId);
    if (current?.slotId === slot.id) return { ok: false as const, reason: "already_in_role" as const };
    // Taxa de entrada (TASK-058, F6-13): cobrada aqui, **dentro da mesma transação que dá a vaga**, e
    // só em inscrição nova — trocar de role carrega a cobrança que já foi paga. Saldo insuficiente
    // recusa a inscrição inteira em vez de dar a vaga fiado (F6-7).
    let feeEntryId = current?.feeEntryId ?? null;
    let charged: bigint | null = null;
    if (!current && event.entryFee > NO_ENTRY_FEE) {
      const paid = await spendCurrencyTx(tx, {
        userId: input.userId,
        currency: "buffunfa",
        amount: event.entryFee,
        kind: "entry_fee",
        reference: { type: "event", id: input.eventId },
        memo: `Taxa de entrada: ${event.name}`,
      });
      if (!paid.ok) return { ok: false as const, reason: "insufficient_funds" as const, fee: event.entryFee, balance: paid.reason === "insufficient_funds" ? paid.balance : 0n };
      feeEntryId = paid.entry.id;
      charged = event.entryFee;
    }
    if (current) await cancel(tx, current.id, null, at);
    const signup = await insertSignup(tx, { eventId: input.eventId, userId: input.userId, slot, decidedBy: null, feeEntryId, at });
    const promoted = current?.status === "confirmed" ? await promoteFirstWaiting(tx, current.slotId, at, signup.id) : null;
    await resequenceSlots(tx, [slot.id, ...(current ? [current.slotId] : [])], at);
    return { ok: true as const, signup: await reload(tx, signup.id), promoted, charged };
  });
}

/** Sai do evento. Vaga confirmada liberada promove o primeiro da espera da role (AC#3). */
export async function leaveEvent(db: Database, input: { eventId: string; userId: string; at?: Date }): Promise<LeaveEventResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false as const, reason: "not_found" as const };
    if (event.status !== "open") return { ok: false as const, reason: "not_open" as const, status: event.status };
    const current = await findActiveSignup(tx, input.eventId, input.userId);
    if (!current) return { ok: false as const, reason: "not_signed_up" as const };
    await cancel(tx, current.id, null, at);
    // Desistir **antes do início** devolve (F6-13). Sair só é possível com o evento `open`, então
    // chegar aqui já é "antes do início": depois disso a inscrição não sai mais, e a taxa fica.
    // A devolução é **estorno**, nunca um UPDATE no lançamento original.
    const refunded = await refundEntryFee(tx, current.feeEntryId, ENTRY_FEE_REFUND_REASONS.left);
    const [cancelled] = await tx.select().from(eventSignups).where(eq(eventSignups.id, current.id));
    const promoted = current.status === "confirmed" ? await promoteFirstWaiting(tx, current.slotId, at) : null;
    await resequenceWaitlist(tx, current.slotId, at);
    return { ok: true as const, signup: toDto(cancelled!), promoted, refunded };
  });
}

/**
 * Caller/owner (ou staff) move um inscrito entre role e espera (AC#4). Mandar para uma role lotada é
 * recusado em vez de estourar a vaga: quem manda decide quem sai primeiro.
 *
 * Com o evento **em andamento** (TASK-093) as regras mudam, e cada uma tem motivo:
 * - confirmado troca de role sem cobrança: a pessoa já está dentro da call, e a taxa é do evento. A taxa e
 *   o `presence_from` vão para a linha nova, senão quem entrou atrasado ganharia presença desde o início;
 * - quem está na espera e ganha vaga é **aceito de verdade**: paga a taxa de novo (o início a devolveu) e a
 *   presença começa no aceite (`acceptFee`);
 * - confirmado não volta para a espera: espera não existe com o evento rodando;
 * - a vaga que sobra não promove ninguém (sem `promoteFirstWaiting`): quem decide é o caller.
 *
 * Em `open` e `closed` o comportamento de antes continua igual, só que a linha nova agora copia também o
 * `presence_from` (sempre null nesses estados, mas a regra fica no lugar certo).
 */
export async function moveEventSignup(
  db: Database,
  input: { eventId: string; userId: string; target: { kind: "role"; slotId: string } | { kind: "waitlist" }; actorUserId: string; at?: Date },
): Promise<MoveEventSignupResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false as const, reason: "not_found" as const };
    if (!EDITABLE_BY_STAFF.includes(event.status)) return { ok: false as const, reason: "closed_event" as const, status: event.status };
    const running = event.status === "running";
    const current = await findActiveSignup(tx, input.eventId, input.userId);
    if (!current) return { ok: false as const, reason: "not_signed_up" as const };
    const slot = await findSlot(tx, input.eventId, input.target.kind === "role" ? input.target.slotId : current.slotId);
    if (!slot) return { ok: false as const, reason: "unknown_role" as const };
    if (input.target.kind === "role" && current.slotId === slot.id && current.status === "confirmed") return { ok: false as const, reason: "already_there" as const };
    if (input.target.kind === "waitlist" && current.status === "waitlist") return { ok: false as const, reason: "already_there" as const };
    if (running && input.target.kind === "waitlist") return { ok: false as const, reason: "waitlist_while_running" as const };
    if (input.target.kind === "role") {
      const free = slot.slots - (await confirmedCount(tx, slot.id)) - (current.slotId === slot.id && current.status === "confirmed" ? 1 : 0);
      if (free <= 0) return { ok: false as const, reason: "role_full" as const };
    }

    // Aceite da espera com o evento rodando: paga de novo (ou reaproveita, se a cobrança não foi estornada)
    // e a presença começa agora. Confirmado trocando de role não passa por aqui: carrega a taxa e a presença.
    let feeEntryId = current.feeEntryId;
    let presenceFrom = current.presenceFrom;
    let charged: bigint | null = null;
    if (running && current.status === "waitlist") {
      const fee = await acceptFee(tx, {
        userId: input.userId,
        actorUserId: input.actorUserId,
        eventId: input.eventId,
        eventName: event.name,
        entryFee: event.entryFee,
        previousFeeEntryId: current.feeEntryId,
      });
      if (!fee.ok) {
        if (fee.reason === "insufficient_funds") return { ok: false as const, reason: "insufficient_funds" as const, fee: fee.fee, balance: fee.balance };
        return { ok: false as const, reason: "not_signed_up" as const };
      }
      feeEntryId = fee.feeEntryId;
      charged = fee.charged;
      presenceFrom = at;
    }

    const previous: SignupPrevious = { roleName: current.roleName, status: current.status, position: current.position };
    await cancel(tx, current.id, input.actorUserId, at);
    const signup = await insertSignup(tx, {
      eventId: input.eventId,
      userId: input.userId,
      slot,
      decidedBy: input.actorUserId,
      force: input.target.kind === "waitlist" ? "waitlist" : "confirmed",
      // Mover não recobra nem devolve: a pessoa continua inscrita no mesmo evento, com a mesma taxa.
      feeEntryId,
      presenceFrom,
      at,
    });
    // Exclui quem acabou de ser mandado para a espera: senão ele voltaria sozinho para a vaga que liberou.
    // Em andamento não promove ninguém (TASK-093, item 6).
    const promoted = !running && current.status === "confirmed" ? await promoteFirstWaiting(tx, current.slotId, at, signup.id) : null;
    await resequenceSlots(tx, [slot.id, current.slotId], at);
    return { ok: true as const, signup: await reload(tx, signup.id), promoted, previous, charged, eventStatus: event.status };
  });
}

/**
 * Tira um inscrito (confirmado ou da espera) com o evento em andamento (TASK-093, item 5). A linha fica
 * como `cancelled`, no histórico. **Sem devolução** de taxa (F6-13) e **sem promoção**: a vaga fica livre
 * e quem decide é o caller. Fora de `running` recusa: antes do início a saída é pelo botão do embed.
 */
export async function removeEventSignup(db: Database, input: { eventId: string; userId: string; actorUserId: string; at?: Date }): Promise<RemoveEventSignupResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false as const, reason: "not_found" as const };
    if (event.status !== "running") return { ok: false as const, reason: "not_running" as const, status: event.status };
    const current = await findActiveSignup(tx, input.eventId, input.userId);
    if (!current) return { ok: false as const, reason: "not_signed_up" as const };
    await cancel(tx, current.id, input.actorUserId, at);
    await resequenceWaitlist(tx, current.slotId, at);
    return {
      ok: true as const,
      signup: await reload(tx, current.id),
      previous: { roleName: current.roleName, status: current.status, position: current.position },
    };
  });
}

/**
 * Ids das inscrições da espera que, se aceitas agora, cobrariam taxa (TASK-093): só com o evento em
 * andamento e taxa maior que zero, e sem a cobrança anterior ainda não estornada. É o que o painel mostra
 * antes do clique. Mesma regra de `acceptFee`, lida sem escrever nada.
 */
export async function listWaitlistAcceptCharges(db: Database, eventId: string): Promise<string[]> {
  const [event] = await db.select({ status: events.status, entryFee: events.entryFee }).from(events).where(eq(events.id, eventId));
  if (!event || event.status !== "running" || event.entryFee <= NO_ENTRY_FEE) return [];
  const waiting = await db
    .select({ id: eventSignups.id, feeEntryId: eventSignups.feeEntryId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.status, "waitlist")));
  const feeIds = waiting.map((w) => w.feeEntryId).filter((id): id is string => id !== null);
  const reversed = new Set<string>();
  if (feeIds.length > 0) {
    const rows = await db.select({ reversalOf: ledgerEntries.reversalOf }).from(ledgerEntries).where(inArray(ledgerEntries.reversalOf, feeIds));
    for (const row of rows) if (row.reversalOf) reversed.add(row.reversalOf);
  }
  return waiting.filter((w) => w.feeEntryId === null || reversed.has(w.feeEntryId)).map((w) => w.id);
}

/* ------------------------------------------- inscrição no meio da call (TASK-086) */

/** Vaga com quantas cadeiras ainda estão livres agora. Só as livres interessam à pergunta (PE7). */
export interface EventFreeRoleSlot {
  id: string;
  name: string;
  free: number;
}

/**
 * Roles do evento com vaga livre, na ordem em que o caller montou o evento. Serve a pergunta do bot
 * para quem entrou no meio: sem nenhuma aqui, a resposta diz que não há vaga em vez de falhar calada.
 */
export async function listEventFreeRoleSlots(db: Database, eventId: string): Promise<EventFreeRoleSlot[]> {
  const rows = await db
    .select({
      id: eventRoleSlots.id,
      name: eventRoleSlots.name,
      slots: eventRoleSlots.slots,
      taken: sql<number>`count(${eventSignups.id}) filter (where ${eventSignups.status} = 'confirmed')`,
    })
    .from(eventRoleSlots)
    .leftJoin(eventSignups, eq(eventSignups.slotId, eventRoleSlots.id))
    .where(and(eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)))
    .groupBy(eventRoleSlots.id, eventRoleSlots.name, eventRoleSlots.slots, eventRoleSlots.sortOrder)
    .orderBy(asc(eventRoleSlots.sortOrder));
  return rows.map((r) => ({ id: r.id, name: r.name, free: r.slots - Number(r.taken) })).filter((r) => r.free > 0);
}

export type AddLateEventSignupResult =
  | ({ ok: true; charged: bigint | null; presenceFrom: Date } & EventSignupChange)
  | { ok: false; reason: "not_found" | "unknown_role" | "already_signed_up" | "role_full" | "unknown_user" | "not_in_call" }
  | { ok: false; reason: "not_running"; status: EventStatus }
  | { ok: false; reason: "insufficient_funds"; fee: bigint; balance: bigint };

/**
 * Inscreve alguém **com o evento já rodando** (TASK-086, PE7/PE8): é o que o caller aceita quando o
 * bot pergunta sobre quem entrou na call sem estar inscrito.
 *
 * Três diferenças para o `joinEventRole`, e cada uma tem motivo:
 * - só com o evento `running` — antes disso a pessoa usa o botão do embed, depois disso não existe
 *   mais o que presenciar;
 * - **não** vai para a espera: role lotada é recusada com `role_full`, porque a pessoa já está dentro
 *   da call e "fica esperando" não quer dizer nada aqui;
 * - grava `presence_from` no instante do aceite, e é só isso que faz a PE8 valer — a medição de
 *   presença continua sendo a mesma, com a janela dessa pessoa começando mais tarde.
 *
 * A taxa de entrada é cobrada igual à inscrição normal (F6-13): entrar atrasado não é entrar de graça.
 * Quem já esteve inscrito **neste** evento, foi tirado e não teve a taxa estornada, não paga de novo: o
 * lançamento antigo é reaproveitado (TASK-093, item 4). O mesmo vale para o aceite pela pergunta do bot.
 */
export async function addLateEventSignup(
  db: Database,
  input: {
    eventId: string;
    userId: string;
    slotId: string;
    actorUserId: string;
    at?: Date;
    /**
     * Canal de voz que a pessoa precisa estar agora (TASK-093). `undefined` = sem restrição (staff e admin);
     * `null` = o evento não tem canal, então ninguém está na call e a recusa é `not_in_call`.
     */
    requiredCallChannelId?: string | null;
  },
): Promise<AddLateEventSignupResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false as const, reason: "not_found" as const };
    if (event.status !== "running") return { ok: false as const, reason: "not_running" as const, status: event.status };
    const slot = await findSlot(tx, input.eventId, input.slotId);
    if (!slot) return { ok: false as const, reason: "unknown_role" as const };
    if (await findActiveSignup(tx, input.eventId, input.userId)) return { ok: false as const, reason: "already_signed_up" as const };
    const [member] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId));
    if (!member) return { ok: false as const, reason: "unknown_user" as const };
    // Conferido antes de qualquer cobrança: quem não está na call não paga nem entra (TASK-093).
    if (input.requiredCallChannelId !== undefined && !(await isInCall(tx, input.userId, input.requiredCallChannelId))) {
      return { ok: false as const, reason: "not_in_call" as const };
    }
    if ((await confirmedCount(tx, slot.id)) >= slot.slots) return { ok: false as const, reason: "role_full" as const };

    const fee = await acceptFee(tx, {
      userId: input.userId,
      actorUserId: input.actorUserId,
      eventId: input.eventId,
      eventName: event.name,
      entryFee: event.entryFee,
      previousFeeEntryId: await latestFeeEntryId(tx, input.eventId, input.userId),
    });
    if (!fee.ok) {
      if (fee.reason === "insufficient_funds") return { ok: false as const, reason: "insufficient_funds" as const, fee: fee.fee, balance: fee.balance };
      return { ok: false as const, reason: "unknown_user" as const };
    }
    const { feeEntryId, charged } = fee;
    const signup = await insertSignup(tx, {
      eventId: input.eventId,
      userId: input.userId,
      slot,
      decidedBy: input.actorUserId,
      force: "confirmed",
      feeEntryId,
      presenceFrom: at,
      at,
    });
    return { ok: true as const, signup: await reload(tx, signup.id), promoted: null, charged, presenceFrom: at };
  });
}

/* ------------------------------------------- reabrir inscrições fechadas (TASK-094) */

/** Horários que a reabertura deixa gravados (antes e depois saem daqui, ME8). */
export interface EventScheduleTimes {
  startsAt: Date | null;
  signupsCloseAt: Date | null;
}

export interface ReopenEventInput extends Partial<EventScheduleTimes> {
  /** Relógio injetável (testes com horário controlado). Padrão: agora. */
  at?: Date;
}

export type ReopenEventResult =
  | { ok: true; event: EventDto; before: EventScheduleTimes; after: EventScheduleTimes; promoted: EventSignupDto[] }
  | { ok: false; reason: "not_found" }
  /** Só `closed` reabre: `status` diz em que estado o evento está, para a frase. */
  | { ok: false; reason: "not_closed"; status: EventStatus }
  /** Início já passou: reabrir não cabe mais antes do início (ME7). */
  | { ok: false; reason: "started" }
  /** Fechamento já passou e nenhum horário novo veio nesta chamada: fecharia de novo no próximo tick. */
  | { ok: false; reason: "closing_passed" }
  | { ok: false; reason: "order" };

/**
 * Reabre inscrições fechadas antes do início (TASK-094, ME7). Tudo numa transação com o evento travado:
 *
 * - confere o estado (só `closed`), e os horários **que ficarão gravados** nesta mesma chamada: um
 *   fechamento já passado não reabre, a menos que venha um horário novo ou nenhum (AC#4). Como a checagem
 *   é com a trava, um tick do agendador que espera a mesma linha reavalia o `WHERE` com o horário novo;
 * - mantém confirmados, espera e taxas pagas: nada é cobrado nem devolvido;
 * - promove a espera **como a abertura de vaga com inscrições abertas já faz** (ME4): em ordem, sem nova
 *   cobrança, até encher cada role, e renumera o que sobrou.
 */
export async function reopenEvent(db: Database, eventId: string, input: ReopenEventInput = {}): Promise<ReopenEventResult> {
  const at = input.at ?? new Date();
  const outcome = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: events.status, startsAt: events.startsAt, signupsCloseAt: events.signupsCloseAt })
      .from(events)
      .where(eq(events.id, eventId))
      .for("update");
    if (!current) return { ok: false as const, reason: "not_found" as const };
    if (current.status !== "closed") return { ok: false as const, reason: "not_closed" as const, status: current.status };
    const before: EventScheduleTimes = { startsAt: current.startsAt, signupsCloseAt: current.signupsCloseAt };
    const after: EventScheduleTimes = {
      startsAt: input.startsAt !== undefined ? input.startsAt : current.startsAt,
      signupsCloseAt: input.signupsCloseAt !== undefined ? input.signupsCloseAt : current.signupsCloseAt,
    };
    if (signupsCloseAfterStart(after.startsAt, after.signupsCloseAt)) return { ok: false as const, reason: "order" as const };
    if (after.startsAt && after.startsAt <= at) return { ok: false as const, reason: "started" as const };
    if (after.signupsCloseAt && after.signupsCloseAt <= at) return { ok: false as const, reason: "closing_passed" as const };

    // `closed_at` volta a nulo: quem fecha de novo ou começa depois grava o carimbo de novo, sem herdar o antigo.
    await tx.update(events).set({ status: "open", closedAt: null, startsAt: after.startsAt, signupsCloseAt: after.signupsCloseAt, updatedAt: at }).where(eq(events.id, eventId));

    const promoted: EventSignupDto[] = [];
    const slots = await tx
      .select({ id: eventRoleSlots.id })
      .from(eventRoleSlots)
      .where(and(eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)))
      .orderBy(asc(eventRoleSlots.sortOrder));
    for (const slot of slots) {
      // Mesma regra de `changeEventRoleSlots` ao abrir vaga com inscrições abertas: para sozinho quando a role enche.
      for (let next = await promoteFirstWaiting(tx, slot.id, at); next; next = await promoteFirstWaiting(tx, slot.id, at)) promoted.push(next);
      await resequenceWaitlist(tx, slot.id, at);
    }
    return { ok: true as const, before, after, promoted };
  });
  if (!outcome.ok) return outcome;
  return { ok: true, event: (await getEvent(db, eventId))!, before: outcome.before, after: outcome.after, promoted: outcome.promoted };
}

/* ------------------------------------------- vagas da role depois de criado o evento (TASK-091) */

export type ChangeEventRoleSlotsResult =
  | { ok: true; changed: boolean; roleName: string; before: number; after: number; promoted: EventSignupDto[]; event: EventDto }
  | { ok: false; reason: "not_found" } | { ok: false; reason: "unknown_role" }
  | { ok: false; reason: "not_editable"; status: EventStatus }
  /** Reduzir abaixo dos confirmados: nada muda e o número diz quantos precisam sair (ME3). */
  | { ok: false; reason: "below_confirmed"; roleName: string; slots: number; confirmed: number };

/** O que a transação decide, antes de o evento ser relido. */
type ChangeOutcome =
  | { ok: true; changed: boolean; roleName: string; before: number; after: number; promoted: EventSignupDto[] }
  | { ok: false; reason: "not_found" } | { ok: false; reason: "unknown_role" }
  | { ok: false; reason: "not_editable"; status: EventStatus }
  | { ok: false; reason: "below_confirmed"; roleName: string; slots: number; confirmed: number };

/**
 * Muda o número de vagas de uma role do evento já criado (TASK-091, ME1 a ME5).
 *
 * Uma transação, nesta ordem:
 * 1. trava o evento com a mesma trava das inscrições. É isso que impede uma inscrição e esta mudança
 *    de passarem juntas e deixarem a role com mais confirmados que vagas (AC5);
 * 2. confere o estado (`roleSlotsEditable`) e que a role é deste evento;
 * 3. reduzir abaixo dos confirmados recusa, sem escolher quem sai (ME3);
 * 4. aumentar com inscrições abertas ou fechadas promove a espera daquela role, em ordem, até encher ou
 *    acabar a fila, e renumera o que sobrou (ME4). Em andamento não promove ninguém (ME5).
 *
 * Nenhum lançamento é criado: a taxa foi paga ao entrar na espera, e o início só devolve a de quem
 * ficou esperando (F6-42), que não entra de novo por aqui. Mesmo valor não muda nada: `changed` é falso
 * e quem chama não publica timeline nem embed.
 */
export async function changeEventRoleSlots(db: Database, input: { eventId: string; slotId: string; slots: number; at?: Date }): Promise<ChangeEventRoleSlotsResult> {
  const at = input.at ?? new Date();
  const outcome = await db.transaction(async (tx): Promise<ChangeOutcome> => {
    const event = await lockEvent(tx, input.eventId);
    if (!event) return { ok: false, reason: "not_found" };
    if (!roleSlotsEditable(event.status)) return { ok: false, reason: "not_editable", status: event.status };
    const slot = await findSlot(tx, input.eventId, input.slotId);
    if (!slot) return { ok: false, reason: "unknown_role" };
    const confirmed = await confirmedCount(tx, slot.id);
    if (input.slots < confirmed) return { ok: false, reason: "below_confirmed", roleName: slot.name, slots: input.slots, confirmed };
    if (input.slots === slot.slots) return { ok: true, changed: false, roleName: slot.name, before: slot.slots, after: slot.slots, promoted: [] };

    await tx.update(eventRoleSlots).set({ slots: input.slots }).where(eq(eventRoleSlots.id, slot.id));
    const promoted: EventSignupDto[] = [];
    if (input.slots > slot.slots && (event.status === "open" || event.status === "closed")) {
      // `promoteFirstWaiting` lê o limite já gravado nesta transação e para sozinho quando a role enche.
      for (let next = await promoteFirstWaiting(tx, slot.id, at); next; next = await promoteFirstWaiting(tx, slot.id, at)) promoted.push(next);
      await resequenceWaitlist(tx, slot.id, at);
    }
    return { ok: true, changed: true, roleName: slot.name, before: slot.slots, after: input.slots, promoted };
  });
  if (!outcome.ok) return outcome;
  // Relido depois do commit: o evento volta com as vagas e a espera já na forma final.
  return { ...outcome, event: (await getEvent(db, input.eventId))! };
}

/**
 * Quem o caller pode aceitar com o evento em andamento, pela busca do painel (TASK-093). Casa o termo, sem
 * diferença de caixa, no nick aprovado e no nome do Discord, como a busca de membros. `%` e `_` são texto
 * (escapados). Fora: banidos e quem tem inscrição ativa neste evento. Quem foi tirado volta a aparecer.
 *
 * `chargeOnAdd` usa a mesma regra de `acceptFee`: cobra quando o evento tem taxa e a última cobrança da
 * pessoa neste evento já foi estornada (ou não existe). Lido em lote, com duas consultas a mais no máximo,
 * nunca uma por pessoa.
 */
export async function listAddCandidates(
  db: Database,
  input: { eventId: string; search: string; callChannelId?: string | null },
): Promise<EventSignupCandidateDto[]> {
  const [event] = await db.select({ entryFee: events.entryFee }).from(events).where(eq(events.id, input.eventId));
  if (!event) return [];
  // Caller (sem restrição de staff): só quem tem sessão de voz aberta no canal do evento. Sem canal, ninguém.
  if (input.callChannelId === null) return [];
  const inCall =
    input.callChannelId === undefined
      ? undefined
      : inArray(
          users.discordId,
          db
            .select({ discordUserId: voiceSessions.discordUserId })
            .from(voiceSessions)
            .where(and(eq(voiceSessions.channelId, input.callChannelId), isNull(voiceSessions.endedAt))),
        );
  const pattern = `%${escapeLike(input.search.toLowerCase())}%`;
  const activeHere = db
    .select({ userId: eventSignups.userId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, input.eventId), inArray(eventSignups.status, [...ACTIVE_EVENT_SIGNUP_STATUSES])));
  const rows = await db
    .select({ userId: users.id, name: memberNick(users) })
    .from(users)
    .where(
      and(
        isNull(users.bannedAt),
        sql`(lower(${users.gameNick}) like ${pattern} escape '\\' or lower(${users.discordUsername}) like ${pattern} escape '\\')`,
        notInArray(users.id, activeHere),
        inCall,
      ),
    )
    .orderBy(asc(memberNick(users)), asc(users.id))
    .limit(ADD_CANDIDATES_LIMIT);
  if (rows.length === 0) return [];

  // Última cobrança de cada candidato neste evento, em uma consulta só (a mesma ordem de latestFeeEntryId).
  const fees = await db
    .select({ userId: eventSignups.userId, feeEntryId: eventSignups.feeEntryId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, input.eventId), inArray(eventSignups.userId, rows.map((r) => r.userId)), isNotNull(eventSignups.feeEntryId)))
    .orderBy(desc(eventSignups.createdAt));
  const latest = new Map<string, string>();
  for (const fee of fees) if (fee.feeEntryId && !latest.has(fee.userId)) latest.set(fee.userId, fee.feeEntryId);
  const reversed = new Set<string>();
  if (latest.size > 0) {
    const reversals = await db.select({ reversalOf: ledgerEntries.reversalOf }).from(ledgerEntries).where(inArray(ledgerEntries.reversalOf, [...latest.values()]));
    for (const row of reversals) if (row.reversalOf) reversed.add(row.reversalOf);
  }

  return rows.map((row) => {
    const previous = latest.get(row.userId);
    const stillOwed = previous !== undefined && !reversed.has(previous);
    return { userId: row.userId, name: row.name ?? "Membro", chargeOnAdd: event.entryFee > NO_ENTRY_FEE && !stillOwed };
  });
}
