import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import type { Database } from "./client.js";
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
}

export type BanUserResult =
  | { ok: true; discordId: string; sessionsRevoked: number; bannedAt: Date }
  | { ok: false; reason: "not_found" | "already_banned" | "self" | "last_admin" | "protected_target" };

/**
 * Bane e corta o acesso na mesma transação: marca a conta e apaga **todas** as sessões dela, para
 * não esperar o próximo login nem uma varredura diária. Trava as linhas de admin (FOR UPDATE) como
 * `revokeRoleGuarded`: dois banimentos concorrentes não podem deixar a comunidade sem admin.
 */
export async function banUser(db: Database, input: BanUserInput): Promise<BanUserResult> {
  const { userId, actorId, reason } = input;
  // Auto-banimento é sempre engano ou pegadinha: quem quer sair não precisa se banir.
  if (userId === actorId) return { ok: false, reason: "self" };
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: users.id, discordId: users.discordId, bannedAt: users.bannedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!target) return { ok: false, reason: "not_found" };
    if (target.bannedAt) return { ok: false, reason: "already_banned" };

    /**
     * Admins ativos (não banidos) que existiriam depois deste banimento.
     *
     * O `for("update")` **sem** `of:` é deliberado: o predicado que precisa ser protegido é
     * `users.banned_at`, então é a linha de `users` que tem de ser travada. Travar só `user_roles`
     * não bastaria — um banimento concorrente nunca altera aquela linha, a trava sairia sem recheck
     * e as duas transações veriam duas admins ativas onde já só há uma. Dois banimentos simultâneos
     * de admins diferentes podem virar deadlock; o Postgres aborta um, que é a falha segura.
     */
    const admins = await tx
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .innerJoin(users, eq(users.id, userRoles.userId))
      .where(and(eq(userRoles.role, "admin"), isNull(users.bannedAt)))
      .for("update");
    if (admins.some((a) => a.userId === userId) && admins.length <= 1) return { ok: false, reason: "last_admin" };

    /**
     * Hierarquia: staff bane membro e caller, mas não bane staff nem admin — só admin faz isso.
     * Sem esta trava, uma conta de staff comprometida derrubaria toda a linha de comando da
     * comunidade (cada banimento já corta o acesso e bloqueia o login de quem poderia reagir).
     */
    const [actorIsAdmin] = await tx
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .where(and(eq(userRoles.userId, actorId), eq(userRoles.role, "admin")));
    if (!actorIsAdmin) {
      const targetRoles = await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, userId));
      if (targetRoles.some((r) => r.role === "staff" || r.role === "admin")) return { ok: false, reason: "protected_target" };
    }

    // Um instante só: é o `banned_at` gravado e também a chave dos cargos guardados desse banimento (TASK-113).
    const bannedAt = new Date();
    await tx.update(users).set({ bannedAt, bannedBy: actorId, banReason: reason, updatedAt: bannedAt }).where(eq(users.id, userId));
    const revoked = await tx.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
    return { ok: true, discordId: target.discordId, sessionsRevoked: revoked.length, bannedAt };
  });
}

export type UnbanUserResult = { ok: true; discordId: string } | { ok: false; reason: "not_found" | "not_banned" };

/**
 * Único caminho de volta. Não recria sessão: o desbanido entra de novo pelo login normal, e assim
 * "voltar a ter acesso" é sempre um login registrado, nunca uma sessão ressuscitada.
 */
export async function unbanUser(db: Database, userId: string): Promise<UnbanUserResult> {
  const [row] = await db
    .update(users)
    .set({ bannedAt: null, bannedBy: null, banReason: null, updatedAt: new Date() })
    .where(and(eq(users.id, userId), isNotNull(users.bannedAt)))
    .returning({ discordId: users.discordId });
  if (row) return { ok: true, discordId: row.discordId };
  const [exists] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
  return { ok: false, reason: exists ? "not_banned" : "not_found" };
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
