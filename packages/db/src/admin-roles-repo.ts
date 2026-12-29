import type { Role } from "@albion-hub/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { capabilitiesKeptByOtherMarks, capabilitySetOf, isCapabilityRole } from "./capabilities-repo.js";
import { lockUsersForModeration } from "./bans-repo.js";
import { roleEnum, userCapabilities, userRoles, users } from "./schema.js";

export interface UserWithRoles {
  id: string;
  discordId: string;
  discordUsername: string;
  displayName: string | null;
  /** Nick aprovado no jogo (TASK-052.03): a busca da tela Acessos acha a pessoa por ele. */
  gameNick: string | null;
  avatar: string | null;
  roles: Role[];
  /** Capacidades gravadas (TASK-052.03): a tela Acessos e o resumo de acesso leem daqui. Ordem estável. */
  capabilities: string[];
}

/** Usuários com papéis (gestão de papéis, TASK-011). Ordem: nome exibido. */
export async function listUsersWithRoles(db: Database): Promise<UserWithRoles[]> {
  const rows = await db
    .select({
      id: users.id,
      discordId: users.discordId,
      discordUsername: users.discordUsername,
      displayName: users.displayName,
      gameNick: users.gameNick,
      avatar: users.avatar,
      role: userRoles.role,
    })
    .from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .orderBy(asc(users.discordUsername));
  // Capacidades de todas as pessoas numa consulta só, agrupadas em memória: nada de uma consulta por pessoa.
  const capRows = await db.select({ userId: userCapabilities.userId, capability: userCapabilities.capability }).from(userCapabilities).orderBy(asc(userCapabilities.capability));
  const capsByUser = new Map<string, string[]>();
  for (const { userId, capability } of capRows) capsByUser.set(userId, [...(capsByUser.get(userId) ?? []), capability]);
  const order = roleEnum.enumValues;
  const byId = new Map<string, UserWithRoles>();
  for (const { role, ...user } of rows) {
    const entry = byId.get(user.id) ?? { ...user, roles: [], capabilities: capsByUser.get(user.id) ?? [] };
    if (role) entry.roles.push(role);
    byId.set(user.id, entry);
  }
  return [...byId.values()].map((u) => ({ ...u, roles: u.roles.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }));
}

export type RevokeRoleResult = "revoked" | "not_granted" | "last_admin";

/** O que um papel de conjunto mudou nas capacidades da pessoa (TASK-052.02, AC10). Nomes do catálogo. */
export interface RoleCapabilityChange {
  granted: boolean;
  capabilitiesAdded: string[];
  capabilitiesRemoved: string[];
}

/**
 * Concede papel (marca) e, **só se a marca é nova**, as capacidades do conjunto (PF3). Login repetido não
 * devolve o que o admin tirou: quem já tinha a marca não ganha nada de novo. Numa transação, com as linhas
 * de `users` travadas pela trava de moderação (quem concede e quem recebe).
 */
export async function grantRoleWithCapabilities(db: Database, userId: string, role: Role, grantedBy: string | null = null): Promise<RoleCapabilityChange> {
  // `member` é concedido a todo login: não tem capacidade, então não precisa de transação nem de trava.
  if (role === "member") {
    const marked = await db.insert(userRoles).values({ userId, role, grantedBy }).onConflictDoNothing().returning({ role: userRoles.role });
    return { granted: marked.length > 0, capabilitiesAdded: [], capabilitiesRemoved: [] };
  }
  return db.transaction(async (tx) => {
    await lockUsersForModeration(tx, grantedBy ? [grantedBy, userId] : [userId]);
    const marked = await tx.insert(userRoles).values({ userId, role, grantedBy }).onConflictDoNothing().returning({ role: userRoles.role });
    if (marked.length === 0 || !isCapabilityRole(role)) return { granted: marked.length > 0, capabilitiesAdded: [], capabilitiesRemoved: [] };
    const added = await tx
      .insert(userCapabilities)
      .values(capabilitySetOf(role).map((capability) => ({ userId, capability, grantedBy })))
      .onConflictDoNothing()
      .returning({ capability: userCapabilities.capability });
    return { granted: true, capabilitiesAdded: added.map((r) => r.capability).sort(), capabilitiesRemoved: [] };
  });
}

/**
 * Remove papel sem nunca deixar a comunidade sem admin **ativo** (não banido). Tirar papel de admin trava
 * ele e todos os admins com `lockUsersForModeration`, a mesma trava do banimento: banir e tirar papel se
 * enxergam, e a contagem é lida depois de travar. Admin banido pode perder o papel, desde que reste um ativo.
 *
 * Caller e staff tiram a marca **e** as capacidades do conjunto, menos as que o outro conjunto marcado ainda dá (AC9).
 */
export async function revokeRoleDetailed(db: Database, userId: string, role: Role): Promise<RoleCapabilityChange & { result: RevokeRoleResult }> {
  const none = { capabilitiesAdded: [], capabilitiesRemoved: [] };
  return db.transaction(async (tx) => {
    if (role === "admin") {
      const { rows, adminIds } = await lockUsersForModeration(tx, [userId]);
      if (!adminIds.has(userId)) return { result: "not_granted", granted: false, ...none };
      const remainingActive = [...adminIds].filter((id) => id !== userId && rows.get(id)?.bannedAt === null);
      if (remainingActive.length === 0) return { result: "last_admin", granted: false, ...none };
    } else {
      await lockUsersForModeration(tx, [userId]);
    }
    const deleted = await tx.delete(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.role, role))).returning({ role: userRoles.role });
    if (deleted.length === 0) return { result: "not_granted", granted: false, ...none };
    if (!isCapabilityRole(role)) return { result: "revoked", granted: true, ...none };
    const kept = await capabilitiesKeptByOtherMarks(tx, userId, role);
    const toRemove = capabilitySetOf(role).filter((name) => !kept.has(name));
    const removed = toRemove.length
      ? await tx
          .delete(userCapabilities)
          .where(and(eq(userCapabilities.userId, userId), inArray(userCapabilities.capability, toRemove)))
          .returning({ capability: userCapabilities.capability })
      : [];
    return { result: "revoked", granted: true, capabilitiesAdded: [], capabilitiesRemoved: removed.map((r) => r.capability).sort() };
  });
}

/** Remove papel e devolve só o resultado (contrato antigo: quem não precisa das capacidades). */
export async function revokeRoleGuarded(db: Database, userId: string, role: Role): Promise<RevokeRoleResult> {
  return (await revokeRoleDetailed(db, userId, role)).result;
}

export async function userExists(db: Database, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
  return Boolean(row);
}
