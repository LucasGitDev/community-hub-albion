import {
  attendanceMemo,
  attendanceReceiptRows,
  attendanceRoleFromMemo,
  attendanceRows,
  attendanceTotal,
  isBuffunfaValue,
  roleBuffunfaEditable,
  type AttendanceRow,
  type BuffunfaRange,
  type EventStatus,
  type ReceiptCredit,
  type SplitPresenceDto,
} from "@albion-hub/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import type { EventTx } from "./events-repo.js";
import { insertLedgerEntry } from "./ledger-repo.js";
import { eventCallWindowMs, listEventPresence } from "./loot-split-repo.js";
import { memberNick } from "./member-nick.js";
import { eventPresenceOverrides, eventRoleSlots, events, ledgerEntries, users } from "./schema.js";

/**
 * Buffunfa por participação em evento (TASK-057, F6-8 a F6-11).
 *
 * O desenho, em uma frase: o valor **por role** vive na vaga do evento (`event_role_slots`), o caller
 * mexe nele até o fechamento, e o fechamento é uma transação só que lê a presença, grava um
 * lançamento por pessoa elegível e carimba `events.buffunfa_paid_at`.
 *
 * Três garantias que não dependem do JavaScript:
 * - **valor dentro do teto do sistema**: checado aqui e, por baixo, pelo `check` de `event_role_slots`;
 * - **paga uma vez só**: o `update ... where buffunfa_paid_at is null` na mesma transação dos
 *   lançamentos é a chave de idempotência — dois cliques simultâneos, um pagamento;
 * - **valor do fechamento para todos daquela role** (F6-9): o rateio lê a coluna da vaga no instante
 *   do pagamento e nada olha para a data da inscrição.
 *
 * A medição de presença **não** é reimplementada: é a mesma `listEventPresence` do loot split, no
 * mesmo relógio (Q6). Se o corte dos 90% e o rateio da prata discordassem sobre quem esteve na call,
 * uma das duas telas estaria mentindo.
 */

export interface EventAttendancePreview {
  windowMs: number;
  measured: boolean;
  paidAt: Date | null;
  rows: AttendanceRow[];
  total: bigint;
}

/** Leitura serve tanto o pool quanto a transação de quem está pagando. */
type Reader = Database | EventTx;

/** Vaga com a faixa e o valor vigente, já em bigint. */
export interface EventRoleBuffunfa extends BuffunfaRange {
  slotId: string;
  name: string;
  value: bigint;
}

export async function listEventRoleBuffunfa(db: Reader, eventId: string): Promise<EventRoleBuffunfa[]> {
  const rows = await db
    .select({
      slotId: eventRoleSlots.id,
      name: eventRoleSlots.name,
      min: eventRoleSlots.buffunfaMin,
      max: eventRoleSlots.buffunfaMax,
      value: eventRoleSlots.buffunfaValue,
    })
    .from(eventRoleSlots)
    // Role tirada (TASK-092) não recebe prêmio: quem estava nela saiu como cancelado, fora do acerto.
    .where(and(eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)))
    .orderBy(eventRoleSlots.sortOrder);
  return rows;
}

/** Uma role cujo valor mudou nesta operação: o que estava gravado e o que ficou. Valor igual não entra. */
export interface RoleBuffunfaChange {
  slotId: string;
  name: string;
  before: bigint;
  after: bigint;
}

export type SetEventRoleBuffunfaResult =
  | { ok: true; roles: number; changes: RoleBuffunfaChange[] }
  | { ok: false; reason: "not_found" | "above_max" | "already_paid" }
  /** Cancelado ou arquivado: o status vai junto para o serviço dizer a frase certa. */
  | { ok: false; reason: "not_editable"; status: EventStatus };

/**
 * Troca o valor de Buffunfa das roles do evento até o fechamento (AC#1, AC#2, AC#3).
 *
 * `slotId` nulo é o **ajuste em lote**: todas as roles do evento passam a valer o mesmo — é o caso
 * que o caller vive, "no geral todas ganham X e depois isso muda" —, e o ajuste individual continua
 * existindo e continua valendo depois do lote, porque é o mesmo UPDATE com um `where` a mais.
 *
 * O que recusa:
 * - **acima do teto do sistema** (`BUFFUNFA_ROLE_MAX`): freio contra o zero a mais digitado. A faixa
 *   do template **não** recusa mais nada aqui — ela é valor de partida (revisão da F6-8/F6-48 na
 *   TASK-072), e é por isso que template antigo com faixa 0 a 0 (F6-51) consegue pagar (AC#6);
 * - **depois de pago**: o ledger é imutável, mudar o valor depois não mudaria nada e só mentiria na
 *   tela (AC#5).
 */
export async function setEventRoleBuffunfa(db: Database, eventId: string, slotId: string | null, value: bigint): Promise<SetEventRoleBuffunfaResult> {
  return db.transaction(async (tx) => {
    const [event] = await tx.select({ status: events.status, paidAt: events.buffunfaPaidAt }).from(events).where(eq(events.id, eventId)).for("update");
    if (!event) return { ok: false as const, reason: "not_found" as const };
    // Cancelado e arquivado recusam antes de tudo: lidos com a linha travada, não no DTO da rota (TASK-090, ME1).
    if (!roleBuffunfaEditable(event.status)) return { ok: false as const, reason: "not_editable" as const, status: event.status };
    if (event.paidAt) return { ok: false as const, reason: "already_paid" as const };
    if (!isBuffunfaValue(value)) return { ok: false as const, reason: "above_max" as const };
    const live = and(eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt));
    const target = slotId === null ? live : and(eq(eventRoleSlots.id, slotId), live);
    // Ordem da vaga no evento: o registro da timeline e o retorno saem na ordem em que o caller vê as roles.
    const before = await tx
      .select({ id: eventRoleSlots.id, name: eventRoleSlots.name, value: eventRoleSlots.buffunfaValue })
      .from(eventRoleSlots)
      .where(target)
      .orderBy(eventRoleSlots.sortOrder);
    const updated = await tx.update(eventRoleSlots).set({ buffunfaValue: value }).where(target).returning({ id: eventRoleSlots.id });
    // Lote sem role nenhuma é evento vazio, não erro: só o ajuste individual precisa achar a vaga.
    if (updated.length === 0 && slotId !== null) return { ok: false as const, reason: "not_found" as const };
    const changes = before.filter((r) => r.value !== value).map((r) => ({ slotId: r.id, name: r.name, before: r.value, after: value }));
    return { ok: true as const, roles: updated.length, changes };
  });
}

/** Presença do evento no formato que o cálculo puro espera (o mesmo DTO do split). */
const toPresence = (c: Awaited<ReturnType<typeof listEventPresence>>[number]): SplitPresenceDto => ({
  discordUserId: c.discordUserId,
  userId: c.userId,
  nick: c.nick,
  signedUp: c.signedUp,
  waitlisted: c.waitlisted,
  roleName: c.roleName,
  presenceMs: c.presenceMs,
  presenceBp: c.presenceBp,
  measuredPresenceBp: c.measuredPresenceBp,
});

/**
 * Prévia (antes do pagamento) e recibo (depois): a mesma conta, com os mesmos valores por role.
 *
 * A presença que entra no corte de 90% é a do **fechamento** (PE5): a medida na call, ou a que o
 * caller editou na tela do loot split. Ela chega pronta em `listEventPresence` — não há uma segunda
 * medição aqui, e é isso que impede o caller de ajustar a presença de um lado e não entender por que
 * o outro não mudou.
 *
 * Depois do pagamento (`buffunfa_paid_at`) a tela não recalcula: quem recebeu e quanto vêm dos
 * lançamentos `event_attendance` gravados, e a presença editada depois só aparece marcada na linha.
 * Editar a presença depois de pago não muda lançamento nenhum (o ledger é imutável) e não muda o
 * recibo; vale para as próximas levas de prata (PE4).
 */
export async function previewEventAttendance(db: Database, eventId: string): Promise<EventAttendancePreview | null> {
  const [event] = await db
    .select({
      startedAt: events.startedAt,
      finishedAt: events.finishedAt,
      channelId: events.presenceChannelId,
      paidAt: events.buffunfaPaidAt,
      waitlistPresenceCounts: events.waitlistPresenceCounts,
    })
    .from(events)
    .where(eq(events.id, eventId));
  if (!event) return null;
  const [present, slots, windowMs] = await Promise.all([listEventPresence(db, eventId), listEventRoleBuffunfa(db, eventId), eventCallWindowMs(db, eventId)]);
  const input = {
    windowMs,
    measured: event.channelId !== null,
    valueByRole: new Map(slots.map((s) => [s.name, s.value])),
    waitlistZeroes: !event.waitlistPresenceCounts,
  };
  const rows = event.paidAt
    ? attendanceReceiptRows(present.map(toPresence), {
        ...input,
        ...(await receiptSources(db, eventId, slots.map((s) => s.name))),
      })
    : attendanceRows(present.map(toPresence), input);
  return { windowMs, measured: event.channelId !== null, paidAt: event.paidAt, rows, total: attendanceTotal(rows) };
}

/** O que o recibo lê do banco além da presença: os lançamentos gravados e quem editou depois do pagamento. */
async function receiptSources(db: Reader, eventId: string, roleNames: readonly string[]): Promise<{ credits: ReceiptCredit[]; editedAfterPayment: Set<string> }> {
  const [credits, editedAfterPayment] = await Promise.all([listAttendanceCredits(db, eventId, roleNames), listEditedAfterPayment(db, eventId)]);
  return { credits, editedAfterPayment };
}

/** Lançamentos `event_attendance` em Buffunfa deste evento: um por pessoa paga, na ordem em que saíram. */
async function listAttendanceCredits(db: Reader, eventId: string, roleNames: readonly string[]): Promise<ReceiptCredit[]> {
  const rows = await db
    .select({
      userId: ledgerEntries.userId,
      discordUserId: users.discordId,
      nick: memberNick(users),
      memo: ledgerEntries.memo,
      amount: ledgerEntries.amount,
    })
    .from(ledgerEntries)
    .innerJoin(users, eq(users.id, ledgerEntries.userId))
    .where(
      and(
        eq(ledgerEntries.kind, "event_attendance"),
        eq(ledgerEntries.currency, "buffunfa"),
        eq(ledgerEntries.referenceType, "event"),
        eq(ledgerEntries.referenceId, eventId),
      ),
    )
    .orderBy(asc(ledgerEntries.createdAt), asc(ledgerEntries.id));
  return rows.map((r) => ({ userId: r.userId, discordUserId: r.discordUserId, nick: r.nick, roleName: attendanceRoleFromMemo(r.memo, roleNames), amount: r.amount }));
}

/**
 * Quem teve a presença editada depois do `buffunfa_paid_at`. A comparação é no banco, e os dois
 * carimbos vêm de `clock_timestamp()` tirados sob a trava do evento: a ordem de edição e de pagamento
 * é a ordem em que aconteceram.
 */
async function listEditedAfterPayment(db: Reader, eventId: string): Promise<Set<string>> {
  const rows = await db
    .select({ discordUserId: eventPresenceOverrides.discordUserId })
    .from(eventPresenceOverrides)
    .innerJoin(events, eq(events.id, eventPresenceOverrides.eventId))
    .where(and(eq(eventPresenceOverrides.eventId, eventId), sql`${eventPresenceOverrides.updatedAt} > ${events.buffunfaPaidAt}`));
  return new Set(rows.map((r) => r.discordUserId));
}

export type PayEventAttendanceResult =
  | { ok: true; alreadyPaid: boolean; preview: EventAttendancePreview }
  | { ok: false; reason: "not_found" | "not_finished" | "not_measured" };

/**
 * Fecha a Buffunfa do evento (AC#3, AC#6): um lançamento `event_attendance` por participante que
 * bateu os 90%, tudo numa transação.
 *
 * Só paga evento `finished`, com a linha do evento travada: evento em andamento ou cancelado depois de
 * iniciado ainda não tem presença fechada, e carimbar `buffunfa_paid_at` nele deixaria a Buffunfa
 * daquele evento impagável para sempre. Recusa com `not_finished`, sem lançamento e sem carimbo.
 *
 * Evento sem `presence_channel_id` é recusado antes de escrever qualquer coisa (F6-11): sem medição
 * não há comparecimento provado, e um carimbo de "pago zero" esconderia isso do caller.
 */
export async function payEventAttendance(db: Database, eventId: string, options: { actorUserId?: string | null } = {}): Promise<PayEventAttendanceResult> {
  const result = await db.transaction(async (tx) => {
    const [event] = await tx
      .select({
        name: events.name,
        status: events.status,
        startedAt: events.startedAt,
        finishedAt: events.finishedAt,
        channelId: events.presenceChannelId,
        paidAt: events.buffunfaPaidAt,
        waitlistPresenceCounts: events.waitlistPresenceCounts,
      })
      .from(events)
      .where(eq(events.id, eventId))
      .for("update");
    if (!event) return { ok: false as const, reason: "not_found" as const };
    // Segunda chamada não credita de novo: quem garante é a trava da linha do evento, não o cliente.
    if (event.paidAt) return { ok: true as const, alreadyPaid: true };
    if (event.status !== "finished") return { ok: false as const, reason: "not_finished" as const };
    if (!event.channelId) return { ok: false as const, reason: "not_measured" as const };

    const [present, slots, windowMs] = await Promise.all([listEventPresence(tx, eventId), listEventRoleBuffunfa(tx, eventId), eventCallWindowMs(tx, eventId)]);
    const rows = attendanceRows(present.map(toPresence), {
      windowMs,
      measured: true,
      valueByRole: new Map(slots.map((s) => [s.name, s.value])),
      waitlistZeroes: !event.waitlistPresenceCounts,
    });

    for (const row of rows) {
      if (row.skip !== null || row.userId === null || row.roleName === null) continue;
      await insertLedgerEntry(tx, {
        userId: row.userId,
        amount: row.amount,
        currency: "buffunfa",
        kind: "event_attendance",
        reference: { type: "event", id: eventId },
        createdBy: options.actorUserId ?? null,
        memo: attendanceMemo(event.name, row.roleName),
      });
    }
    // O carimbo fecha o pagamento na mesma transação dos lançamentos: ou tudo existe, ou nada existe.
    const updated = await tx
      .update(events)
      .set({ buffunfaPaidAt: sql`clock_timestamp()`, updatedAt: sql`now()` })
      .where(and(eq(events.id, eventId), isNull(events.buffunfaPaidAt)))
      .returning({ id: events.id });
    if (updated.length === 0) return { ok: false as const, reason: "not_found" as const };
    return { ok: true as const, alreadyPaid: false };
  });
  if (!result.ok) return result;
  return { ok: true, alreadyPaid: result.alreadyPaid, preview: (await previewEventAttendance(db, eventId))! };
}
