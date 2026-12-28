import { and, asc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import type { Database } from "./client.js";
import { applyBanToBlacklist, removeBanEntries, type BanBlacklistOutcome, type BlacklistTx, type EntryRow } from "./blacklist-repo.js";
import { sessions, userRoles, users } from "./schema.js";

/**
 * Banimento de jogador (TASK-050). Soft delete: a conta continua na lista, marcada, com motivo,
 * autor e data. O nick continua ocupado e o extrato fica intacto — nenhum lançamento é criado aqui,
 * nem no banir nem no desbanir (Q24/Q25: ledger é append-only e não se mexe por moderação).
 *
 * Banir é escalada de privilégio se malfeito, então as recusas moram no banco, dentro de uma
 * transação, e não só no controller: quem chamar de outro lugar herda as mesmas travas.
 */

export interface BanStatus {
  bannedAt: Date;
  banReason: string;
  bannedBy: string | null;
}

export interface BanUserInput {
  userId: string;
  actorId: string;
  reason: string;
  /** Texto do mural da blacklist (opcional, BL7). O motivo nunca vira mural sozinho. */
  publicText?: string | null;
}

export type BanUserResult =
  | { ok: true; discordId: string; sessionsRevoked: number; bannedAt: Date; blacklist: BanBlacklistOutcome }
  | { ok: false; reason: "not_found" | "already_banned" | "self" | "last_admin" | "protected_target" };

/**
 * Bane e corta o acesso na mesma transação: marca a conta e apaga **todas** as sessões dela, para
 * não esperar o próximo login nem uma varredura diária. Trava as linhas de admin (FOR UPDATE) como
 * `revokeRoleGuarded`: dois banimentos concorrentes não podem deixar a comunidade sem admin.
 */
export async function banUser(db: Database, input: BanUserInput): Promise<BanUserResult> {
  const { userId, actorId, reason, publicText = null } = input;
  // Auto-banimento é sempre engano ou pegadinha: quem quer sair não precisa se banir.
  if (userId === actorId) return { ok: false, reason: "self" };
  return db.transaction(async (tx) => {
    // Ordem de travas (ver blacklist-repo.ts): ator, alvo e todos os admins numa consulta só, em ordem de id.
    const { rows, adminIds } = await lockUsersForModeration(tx, [actorId, userId]);
    const target = rows.get(userId);
    if (!target) return { ok: false, reason: "not_found" };
    if (target.bannedAt) return { ok: false, reason: "already_banned" };

    /**
     * Admins ativos (não banidos), lidos depois de travados. Como todo admin está travado, dois banimentos
     * simultâneos se enxergam e o último admin nunca some por corrida.
     */
    const activeAdmins = [...adminIds].filter((id) => rows.get(id)?.bannedAt === null);
    if (activeAdmins.includes(userId) && activeAdmins.length <= 1) return { ok: false, reason: "last_admin" };

    /**
     * Hierarquia: staff bane membro e caller, mas não bane staff nem admin — só admin faz isso.
     * Sem esta trava, uma conta de staff comprometida derrubaria toda a linha de comando da
     * comunidade (cada banimento já corta o acesso e bloqueia o login de quem poderia reagir).
     */
    if (!adminIds.has(actorId)) {
      const targetRoles = await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, userId));
      if (targetRoles.some((r) => r.role === "staff" || r.role === "admin")) return { ok: false, reason: "protected_target" };
    }

    // Um instante só: é o `banned_at` gravado e também a chave dos cargos guardados desse banimento (TASK-113).
    const bannedAt = new Date();
    await tx.update(users).set({ bannedAt, bannedBy: actorId, banReason: reason, updatedAt: bannedAt }).where(eq(users.id, userId));
    const revoked = await tx.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
    // Blacklist na mesma transação (BL2): se o banimento vale, a entrada existe; se não vale, nenhuma das duas.
    const blacklist = await applyBanToBlacklist(tx, {
      userId,
      actorId,
      bannedAt,
      reason,
      publicText,
      identity: { gameNick: target.gameNick, discordId: target.discordId, discordUsername: target.discordUsername, albionPlayerId: target.albionPlayerId },
    });
    return { ok: true, discordId: target.discordId, sessionsRevoked: revoked.length, bannedAt, blacklist };
  });
}

export type UnbanUserResult =
  | { ok: true; discordId: string; removedBlacklistEntries: EntryRow[] }
  | { ok: false; reason: "not_found" | "not_banned" };

/**
 * Único caminho de volta. Não recria sessão: o desbanido entra de novo pelo login normal, e assim
 * "voltar a ter acesso" é sempre um login registrado, nunca uma sessão ressuscitada.
 * Na mesma transação tira a entrada da blacklist que este banimento criou (BL3); a manual continua.
 */
export async function unbanUser(db: Database, userId: string, actorId: string | null = null): Promise<UnbanUserResult> {
  return db.transaction(async (tx) => {
    const { rows } = await lockUsersForModeration(tx, actorId ? [actorId, userId] : [userId]);
    const target = rows.get(userId);
    if (!target) return { ok: false, reason: "not_found" };
    if (!target.bannedAt) return { ok: false, reason: "not_banned" };
    await tx.update(users).set({ bannedAt: null, bannedBy: null, banReason: null, updatedAt: new Date() }).where(and(eq(users.id, userId), isNotNull(users.bannedAt)));
    const removedBlacklistEntries = await removeBanEntries(tx, { userId, actorId, bannedAt: target.bannedAt });
    return { ok: true, discordId: target.discordId, removedBlacklistEntries };
  });
}

/** Estado de banimento por id interno. `null` = conta ativa (ou inexistente). */
export async function getBanStatus(db: Database, userId: string): Promise<BanStatus | null> {
  const [row] = await db.select({ bannedAt: users.bannedAt, banReason: users.banReason, bannedBy: users.bannedBy }).from(users).where(eq(users.id, userId));
  if (!row?.bannedAt) return null;
  return { bannedAt: row.bannedAt, banReason: row.banReason ?? "", bannedBy: row.bannedBy };
}

/**
 * Estado de banimento pelo snowflake do Discord, para o bot recusar **antes** de criar conta:
 * quem está banido não pode virar um usuário novo só por clicar no botão de inscrição.
 */
export async function getBanStatusByDiscordId(db: Database, discordId: string): Promise<BanStatus | null> {
  const [row] = await db
    .select({ bannedAt: users.bannedAt, banReason: users.banReason, bannedBy: users.bannedBy })
    .from(users)
    .where(and(eq(users.discordId, discordId), isNotNull(users.bannedAt)));
  if (!row?.bannedAt) return null;
  return { bannedAt: row.bannedAt, banReason: row.banReason ?? "", bannedBy: row.bannedBy };
}

/**
 * Staff não mexe em staff nem em admin, banindo ou tentando de novo a remoção de cargos (N2, TASK-113 AC#4).
 * Mesma regra do `banUser`: só admin passa por cima. Fora da transação, para a nova tentativa.
 */
export async function isBanTargetProtected(db: Database, actorId: string, targetId: string): Promise<boolean> {
  const [actorIsAdmin] = await db.select({ userId: userRoles.userId }).from(userRoles).where(and(eq(userRoles.userId, actorId), eq(userRoles.role, "admin")));
  if (actorIsAdmin) return false;
  const targetRoles = await db.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, targetId));
  return targetRoles.some((r) => r.role === "staff" || r.role === "admin");
}

/** Só para teste/diagnóstico: quantos admins ativos existem além de um dado usuário. */
export async function countOtherActiveAdmins(db: Database, userId: string): Promise<number> {
  const rows = await db
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(eq(userRoles.role, "admin"), isNull(users.bannedAt), ne(userRoles.userId, userId)));
  return rows.length;
}

/** Linha de `users` travada por `lockUsersForModeration`. */
export interface LockedUser {
  id: string;
  discordId: string;
  discordUsername: string;
  gameNick: string | null;
  albionPlayerId: string | null;
  bannedAt: Date | null;
}

/**
 * Trava, numa consulta só e em ordem de id, as linhas de `users` pedidas **e todos os admins** (TASK-114.01,
 * correção de deadlock). Os admins entram sempre: um banimento lê a lista de admins, então ela tem de estar
 * travada inteira, senão dois banimentos de admins se cruzam. Depois de travar, os papéis são lidos de novo: se
 * apareceu admin que não estava travado, a trava recomeça com ele incluído. Toda transação que trava usuários
 * usa esta função, então a ordem é sempre a mesma e não há ciclo (A segura A e quer B, B segura B e quer A).
 */
export async function lockUsersForModeration(tx: BlacklistTx, ids: readonly string[]): Promise<{ rows: Map<string, LockedUser>; adminIds: Set<string> }> {
  const columns = {
    id: users.id,
    discordId: users.discordId,
    discordUsername: users.discordUsername,
    gameNick: users.gameNick,
    albionPlayerId: users.albionPlayerId,
    bannedAt: users.bannedAt,
  };
  for (let attempt = 0; attempt < 10; attempt++) {
    const adminsBefore = await tx.select({ userId: userRoles.userId }).from(userRoles).where(eq(userRoles.role, "admin"));
    const wanted = [...new Set([...ids, ...adminsBefore.map((a) => a.userId)])];
    const locked = await tx.select(columns).from(users).where(inArray(users.id, wanted)).orderBy(asc(users.id)).for("update");
    const adminsNow = await tx.select({ userId: userRoles.userId }).from(userRoles).where(eq(userRoles.role, "admin"));
    if (adminsNow.every((a) => wanted.includes(a.userId))) {
      return { rows: new Map(locked.map((r) => [r.id, r])), adminIds: new Set(adminsNow.map((a) => a.userId)) };
    }
  }
  throw new Error("admins mudaram sem parar durante a trava de usuários");
}
