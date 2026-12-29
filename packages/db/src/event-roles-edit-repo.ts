import { ACTIVE_EVENT_SIGNUP_STATUSES, roleNameKey, roleSlotsEditable, type EventStatus } from "@albion-hub/shared";
import { and, count, eq, inArray, isNull, max } from "drizzle-orm";
import type { Database } from "./client.js";
import { eventRoles as eventRolesCatalog, eventRoleSlots, eventSignups, events } from "./schema.js";

/**
 * Roles do evento já criado: adicionar, renomear e tirar (TASK-092, ME6). Só mexe naquele evento; o template
 * e os outros eventos ficam como estão.
 *
 * Mesma disciplina das vagas (TASK-091): uma transação que trava a linha do evento **antes** da role. Quem
 * se inscreve também trava o evento, então uma inscrição e a remoção da role não passam juntas: quando a
 * inscrição lê `removed_at`, ou ainda não foi removida (e a remoção espera), ou já foi (e a inscrição recusa).
 *
 * Tirar **marca** `removed_at`, nunca apaga a linha: a inscrição aponta para a vaga com `cascade`, e apagar
 * levaria junto o histórico de quem saiu (F6-14 e o acerto dependem dele).
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Trava o evento e devolve o estado dele, ou `null` quando não existe. */
async function lockEventStatus(tx: Tx, eventId: string): Promise<EventStatus | null> {
  const [row] = await tx.select({ status: events.status }).from(events).where(eq(events.id, eventId)).for("update");
  return row?.status ?? null;
}

/** Roles vivas do evento, com o nome e o id, para checar nome repetido e o limite. */
async function liveSlots(tx: Tx, eventId: string): Promise<{ id: string; name: string }[]> {
  return tx
    .select({ id: eventRoleSlots.id, name: eventRoleSlots.name })
    .from(eventRoleSlots)
    .where(and(eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)));
}

/** Uma role viva deste evento, ou `null`: role tirada ou de outro evento é a mesma recusa para quem chama. */
async function findLiveSlot(tx: Tx, eventId: string, slotId: string) {
  const [slot] = await tx
    .select({ id: eventRoleSlots.id, name: eventRoleSlots.name, slots: eventRoleSlots.slots, buffunfaValue: eventRoleSlots.buffunfaValue })
    .from(eventRoleSlots)
    .where(and(eq(eventRoleSlots.id, slotId), eq(eventRoleSlots.eventId, eventId), isNull(eventRoleSlots.removedAt)));
  return slot ?? null;
}

export type EventRoleEditStatusFailure = { ok: false; reason: "not_found" } | { ok: false; reason: "not_editable"; status: EventStatus };

export type AddEventRoleResult =
  | { ok: true; slotId: string; name: string; slots: number; buffunfaValue: bigint }
  | EventRoleEditStatusFailure
  | { ok: false; reason: "unknown_catalog_role" }
  | { ok: false; reason: "name_taken"; name: string }
  | { ok: false; reason: "limit"; limit: number };

/**
 * Adiciona uma role ao evento: do catálogo (`roleId`, nome copiado do catálogo) ou com nome livre. Entra no
 * fim da ordem. Nome repetido entre as vivas (sem diferença de caixa nem espaço nas pontas) e o limite de
 * botões do embed recusam antes de gravar. O prêmio nasce como o valor escolhido, com a faixa igual a ele:
 * numa role nova, não há faixa de template para sugerir.
 */
export async function addEventRole(
  db: Database,
  input: { eventId: string; roleId?: string; name?: string; slots: number; buffunfaValue: bigint; limit: number },
): Promise<AddEventRoleResult> {
  return db.transaction(async (tx): Promise<AddEventRoleResult> => {
    const status = await lockEventStatus(tx, input.eventId);
    if (!status) return { ok: false, reason: "not_found" };
    if (!roleSlotsEditable(status)) return { ok: false, reason: "not_editable", status };

    let name = input.name ?? "";
    let roleId: string | null = null;
    if (input.roleId) {
      const [catalog] = await tx.select({ id: eventRolesCatalog.id, name: eventRolesCatalog.name }).from(eventRolesCatalog).where(eq(eventRolesCatalog.id, input.roleId));
      if (!catalog) return { ok: false, reason: "unknown_catalog_role" };
      name = catalog.name;
      roleId = catalog.id;
    }

    const live = await liveSlots(tx, input.eventId);
    if (live.length >= input.limit) return { ok: false, reason: "limit", limit: input.limit };
    const key = roleNameKey(name);
    if (live.some((s) => roleNameKey(s.name) === key)) return { ok: false, reason: "name_taken", name: name.trim() };

    const [top] = await tx.select({ top: max(eventRoleSlots.sortOrder) }).from(eventRoleSlots).where(eq(eventRoleSlots.eventId, input.eventId));
    const [row] = await tx
      .insert(eventRoleSlots)
      .values({
        eventId: input.eventId,
        roleId,
        name: name.trim(),
        slots: input.slots,
        sortOrder: (top?.top ?? -1) + 1,
        buffunfaMin: input.buffunfaValue,
        buffunfaMax: input.buffunfaValue,
        buffunfaValue: input.buffunfaValue,
      })
      .returning({ id: eventRoleSlots.id, name: eventRoleSlots.name, slots: eventRoleSlots.slots, buffunfaValue: eventRoleSlots.buffunfaValue });
    return { ok: true, slotId: row!.id, name: row!.name, slots: row!.slots, buffunfaValue: row!.buffunfaValue };
  });
}

export type RenameEventRoleResult =
  | { ok: true; changed: boolean; before: string; after: string; slotId: string; signupsRenamed: number }
  | EventRoleEditStatusFailure
  | { ok: false; reason: "unknown_role" }
  | { ok: false; reason: "name_taken"; name: string };

/**
 * Renomeia a role: mantém a vaga e os inscritos. A inscrição guarda o nome (`role_name`, no schema): as
 * **ativas** passam a mostrar o nome novo; as canceladas ficam com o nome de quando saíram, que é o
 * histórico. Mesmo nome (sem diferença de caixa, consigo mesma) não grava nada.
 */
export async function renameEventRole(db: Database, input: { eventId: string; slotId: string; name: string }): Promise<RenameEventRoleResult> {
  return db.transaction(async (tx): Promise<RenameEventRoleResult> => {
    const status = await lockEventStatus(tx, input.eventId);
    if (!status) return { ok: false, reason: "not_found" };
    if (!roleSlotsEditable(status)) return { ok: false, reason: "not_editable", status };
    const slot = await findLiveSlot(tx, input.eventId, input.slotId);
    if (!slot) return { ok: false, reason: "unknown_role" };
    const name = input.name.trim();
    if (name === slot.name) return { ok: true, changed: false, before: slot.name, after: slot.name, slotId: slot.id, signupsRenamed: 0 };
    const key = roleNameKey(name);
    const clash = (await liveSlots(tx, input.eventId)).some((s) => s.id !== slot.id && roleNameKey(s.name) === key);
    if (clash) return { ok: false, reason: "name_taken", name };

    await tx.update(eventRoleSlots).set({ name }).where(eq(eventRoleSlots.id, slot.id));
    const renamed = await tx
      .update(eventSignups)
      .set({ roleName: name })
      .where(and(eq(eventSignups.slotId, slot.id), inArray(eventSignups.status, [...ACTIVE_EVENT_SIGNUP_STATUSES])))
      .returning({ id: eventSignups.id });
    return { ok: true, changed: true, before: slot.name, after: name, slotId: slot.id, signupsRenamed: renamed.length };
  });
}

export type RemoveEventRoleResult =
  | { ok: true; roleName: string; slotId: string }
  | EventRoleEditStatusFailure
  | { ok: false; reason: "unknown_role" }
  /** Gente inscrita (confirmada ou na espera): `active` diz quantas precisam sair antes (ME6). */
  | { ok: false; reason: "has_signups"; roleName: string; active: number }
  | { ok: false; reason: "last_role" };

/**
 * Tira a role do evento marcando `removed_at`. Recusa com inscrição ativa (confirmada ou na espera), dizendo
 * quantas pessoas mover, e recusa tirar a última role viva: evento sem role não tem como receber inscrição.
 * O histórico de inscrições canceladas fica na linha, intacto.
 */
export async function removeEventRole(db: Database, input: { eventId: string; slotId: string; at?: Date }): Promise<RemoveEventRoleResult> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx): Promise<RemoveEventRoleResult> => {
    const status = await lockEventStatus(tx, input.eventId);
    if (!status) return { ok: false, reason: "not_found" };
    if (!roleSlotsEditable(status)) return { ok: false, reason: "not_editable", status };
    const slot = await findLiveSlot(tx, input.eventId, input.slotId);
    if (!slot) return { ok: false, reason: "unknown_role" };
    const [active] = await tx
      .select({ total: count() })
      .from(eventSignups)
      .where(and(eq(eventSignups.slotId, slot.id), inArray(eventSignups.status, [...ACTIVE_EVENT_SIGNUP_STATUSES])));
    if ((active?.total ?? 0) > 0) return { ok: false, reason: "has_signups", roleName: slot.name, active: active!.total };
    const live = await liveSlots(tx, input.eventId);
    if (live.length <= 1) return { ok: false, reason: "last_role" };
    await tx.update(eventRoleSlots).set({ removedAt: at }).where(eq(eventRoleSlots.id, slot.id));
    return { ok: true, roleName: slot.name, slotId: slot.id };
  });
}
