import { type BanRoleStatus } from "@albion-hub/shared";
import { and, asc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { banRoles, users } from "./schema.js";

/**
 * Cargos que um banimento tirou do Discord (TASK-113, BL1). Quem escreve é o serviço do banimento; este
 * arquivo só grava o estado e lê. Regras que o próprio SQL garante (ver a migration 0034):
 * - uma linha por (usuário, banimento, cargo): gravar de novo é no-op;
 * - `removed` é terminal: nenhuma escrita aqui volta um cargo que já saiu para `not_removed`;
 * - `not_removed` sempre leva motivo.
 */

/** Motivo do cargo guardado antes de a remoção tentar tirá-lo: o estado "ainda não tentado" existe no banco. */
export const BAN_ROLE_PENDING_REASON = "Ainda não tentado";

export interface BanRoleRow {
  userId: string;
  roleId: string;
  roleName: string;
  status: BanRoleStatus;
  reason: string | null;
}

export interface BanEpisode {
  userId: string;
  /** `banned_at` do banimento: identifica o banimento, não só o usuário. */
  bannedAt: Date;
}

/** Guarda os cargos do banimento **antes** de tentar tirá-los. Quem já estava guardado fica como está. */
export async function recordBanRoles(db: Database, input: BanEpisode & { roles: { roleId: string; roleName: string }[] }): Promise<void> {
  if (input.roles.length === 0) return;
  await db
    .insert(banRoles)
    .values(input.roles.map((r) => ({ userId: input.userId, bannedAt: input.bannedAt, roleId: r.roleId, roleName: r.roleName, status: "not_removed" as const, reason: BAN_ROLE_PENDING_REASON })))
    .onConflictDoNothing();
}

export async function markBanRoleRemoved(db: Database, input: BanEpisode & { roleId: string }): Promise<void> {
  await db
    .update(banRoles)
    .set({ status: "removed", reason: null, updatedAt: sql`now()` })
    .where(and(eq(banRoles.userId, input.userId), eq(banRoles.bannedAt, input.bannedAt), eq(banRoles.roleId, input.roleId), ne(banRoles.status, "removed")));
}

export async function markBanRoleNotRemoved(db: Database, input: BanEpisode & { roleId: string; reason: string }): Promise<void> {
  await db
    .update(banRoles)
    .set({ status: "not_removed", reason: input.reason, updatedAt: sql`now()` })
    .where(and(eq(banRoles.userId, input.userId), eq(banRoles.bannedAt, input.bannedAt), eq(banRoles.roleId, input.roleId), ne(banRoles.status, "removed")));
}

/**
 * Cargo que ainda consta como não removido e que o Discord já não mostra na pessoa: saiu por outro caminho
 * (ex.: queda do processo depois do Discord ter aceitado a remoção). Vira `removed`, sem motivo.
 */
export async function markBanRolesGone(db: Database, input: BanEpisode & { presentRoleIds: readonly string[] }): Promise<void> {
  const conditions = [eq(banRoles.userId, input.userId), eq(banRoles.bannedAt, input.bannedAt), eq(banRoles.status, "not_removed")];
  if (input.presentRoleIds.length > 0) conditions.push(notInArray(banRoles.roleId, [...input.presentRoleIds]));
  await db.update(banRoles).set({ status: "removed", reason: null, updatedAt: sql`now()` }).where(and(...conditions));
}

/** Cargos guardados de um banimento específico, por nome. */
export async function listBanRolesOfEpisode(db: Database, input: BanEpisode): Promise<BanRoleRow[]> {
  const rows = await db
    .select({ userId: banRoles.userId, roleId: banRoles.roleId, roleName: banRoles.roleName, status: banRoles.status, reason: banRoles.reason })
    .from(banRoles)
    .where(and(eq(banRoles.userId, input.userId), eq(banRoles.bannedAt, input.bannedAt)))
    .orderBy(asc(banRoles.roleName));
  return rows;
}

/**
 * Cargos guardados do banimento **vigente** de cada usuário pedido. O join exige `banned_at` igual ao da conta:
 * cargos de um banimento já desfeito nunca aparecem como se fossem do atual.
 */
export async function listCurrentBanRoles(db: Database, userIds: readonly string[]): Promise<Map<string, BanRoleRow[]>> {
  const result = new Map<string, BanRoleRow[]>();
  if (userIds.length === 0) return result;
  const rows = await db
    .select({ userId: banRoles.userId, roleId: banRoles.roleId, roleName: banRoles.roleName, status: banRoles.status, reason: banRoles.reason })
    .from(banRoles)
    .innerJoin(users, and(eq(users.id, banRoles.userId), eq(users.bannedAt, banRoles.bannedAt)))
    .where(inArray(banRoles.userId, [...userIds]))
    .orderBy(asc(banRoles.roleName));
  for (const row of rows) {
    const list = result.get(row.userId) ?? [];
    list.push(row);
    result.set(row.userId, list);
  }
  return result;
}
