import { and, asc, desc, eq, getTableColumns, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { alias } from "drizzle-orm/pg-core";
import { memberNick } from "./member-nick.js";
import { nickRequests, users } from "./schema.js";

/** Quem indicou o membro que pediu o nick (TASK-123). Null quando a indicação não foi informada (pedido antigo). */
export interface NickRequestReferrer {
  id: string;
  discordId: string;
  name: string | null;
  gameNick: string | null;
}

export type NickRequest = typeof nickRequests.$inferSelect;

export interface NickStatus {
  /** Nick vigente (aprovado); null se nunca aprovado. */
  gameNick: string | null;
  pending: NickRequest | null;
  /** Última decisão, se foi recusa (motivo aparece pro membro em /nick, TASK-013). */
  lastRejected: NickRequest | null;
}

/** Nick vigente e solicitação pendente do usuário (GET /api/me/nick). */
export async function getNickStatus(db: Database, userId: string): Promise<NickStatus> {
  const [user] = await db.select({ gameNick: users.gameNick }).from(users).where(eq(users.id, userId));
  const [pending] = await db
    .select()
    .from(nickRequests)
    .where(and(eq(nickRequests.userId, userId), eq(nickRequests.status, "pending")))
    .orderBy(desc(nickRequests.createdAt))
    .limit(1);
  const [lastDecided] = await db
    .select()
    .from(nickRequests)
    .where(and(eq(nickRequests.userId, userId), isNotNull(nickRequests.decidedAt)))
    .orderBy(desc(nickRequests.decidedAt))
    .limit(1);
  return { gameNick: user?.gameNick ?? null, pending: pending ?? null, lastRejected: lastDecided?.status === "rejected" ? lastDecided : null };
}

/**
 * Cria a solicitação pendente ou, se já existe uma, troca o nick dela (AC#2: uma pendente por usuário).
 * Upsert atômico no índice único parcial: duas requisições simultâneas nunca geram duas pendentes.
 * Não toca `users.game_nick`: nick vigente e acesso ficam até a staff aprovar (Q31).
 */
export async function requestNick(db: Database, userId: string, nick: string): Promise<{ request: NickRequest; created: boolean }> {
  const [row] = await db
    .insert(nickRequests)
    .values({ userId, nick })
    .onConflictDoUpdate({
      target: nickRequests.userId,
      targetWhere: sql`${nickRequests.status} = 'pending'`,
      set: { nick, updatedAt: sql`now()` },
    })
    // xmax = 0 só em linha recém-inserida (no upsert que atualiza, xmax é o id da transação).
    .returning({ ...getTableColumns(nickRequests), inserted: sql<boolean>`(xmax = 0)` });
  const { inserted, ...request } = row!;
  return { request, created: inserted };
}

/** Fila da staff (TASK-013): pendentes, mais antigas primeiro, com o usuário. */
export async function listPendingNickRequests(db: Database) {
  const referrer = alias(users, "referrer");
  const rows = await db
    .select({
      request: nickRequests,
      user: { id: users.id, discordId: users.discordId, discordUsername: users.discordUsername, displayName: users.displayName, gameNick: users.gameNick },
      referrer: { id: referrer.id, discordId: referrer.discordId, name: memberNick(referrer), gameNick: referrer.gameNick },
    })
    .from(nickRequests)
    .innerJoin(users, eq(users.id, nickRequests.userId))
    .leftJoin(referrer, eq(referrer.id, users.referredBy))
    .where(eq(nickRequests.status, "pending"))
    .orderBy(asc(nickRequests.createdAt));
  return rows.map(({ referrer: ref, ...rest }) => ({ ...rest, referrer: toReferrer(ref) }));
}

/** Grava o nick vigente sem passar pela fila (seed de dev/e2e). Aprovação real é da TASK-013. */
export async function setGameNick(db: Database, userId: string, gameNick: string | null): Promise<void> {
  await db.update(users).set({ gameNick, updatedAt: sql`now()` }).where(eq(users.id, userId));
}

export type NickDecision = "approved" | "rejected";

export interface DecideNickRequestInput {
  requestId: string;
  decision: NickDecision;
  deciderUserId: string;
  note: string | null;
  /**
   * Grafia oficial do jogo, consultada antes da transação (TASK-118, NJ1). Só vale se for o mesmo nick do pedido
   * travado, ignorando maiúsculas: o pedido pode ter mudado enquanto a consulta esperava. Senão vale o do pedido.
   */
  officialNick?: string | null;
}

export type DecideNickRequestResult =
  | { ok: true; request: NickRequest; previousGameNick: string | null }
  | { ok: false; reason: "not_found" | "not_pending" | "banned" };

/**
 * Decisão da staff (TASK-013). Uma transação: UPDATE condicional `status = 'pending'` (só uma decisão vence,
 * mesmo concorrente) + auditoria (decided_by/at/note). Aprovar grava `users.game_nick`; recusar não toca o nick vigente.
 */
export async function decideNickRequest(db: Database, input: DecideNickRequestInput): Promise<DecideNickRequestResult> {
  return db.transaction(async (tx) => {
    // Nick do pedido travado agora: a grafia oficial só entra se ainda for o mesmo nick (TASK-118, NJ1).
    let lockedNick: string | null = null;
    if (input.decision === "approved") {
      // Banido não recebe nick nem o cargo Membro (TASK-113, item 7). Ordem de travas: primeiro o pedido, depois o
      // usuário. Recusar trava o pedido e depois o usuário (no fluxo original), então aprovar tem de seguir a mesma
      // ordem: travar o usuário antes causaria deadlock entre aprovar e recusar. O banimento trava só o usuário.
      const [pending] = await tx
        .select({ userId: nickRequests.userId, nick: nickRequests.nick })
        .from(nickRequests)
        .where(and(eq(nickRequests.id, input.requestId), eq(nickRequests.status, "pending")))
        .for("update");
      if (pending) {
        lockedNick = pending.nick;
        const [owner] = await tx.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, pending.userId)).for("update");
        if (owner?.bannedAt) return { ok: false, reason: "banned" };
      }
    }
    const official = input.decision === "approved" && lockedNick && input.officialNick && input.officialNick.toLowerCase() === lockedNick.toLowerCase() ? input.officialNick : null;
    const [request] = await tx
      .update(nickRequests)
      .set({ status: input.decision, decidedAt: sql`now()`, decidedBy: input.deciderUserId, decisionNote: input.note, updatedAt: sql`now()`, ...(official ? { nick: official } : {}) })
      .where(and(eq(nickRequests.id, input.requestId), eq(nickRequests.status, "pending")))
      .returning();
    if (!request) {
      const [exists] = await tx.select({ id: nickRequests.id }).from(nickRequests).where(eq(nickRequests.id, input.requestId));
      return { ok: false, reason: exists ? "not_pending" : "not_found" };
    }
    const [user] = await tx.select({ gameNick: users.gameNick }).from(users).where(eq(users.id, request.userId)).for("update");
    const previousGameNick = user?.gameNick ?? null;
    if (input.decision === "approved") await tx.update(users).set({ gameNick: request.nick, updatedAt: sql`now()` }).where(eq(users.id, request.userId));
    return { ok: true, request, previousGameNick };
  });
}

/** Guarda o id da mensagem do embed da staff (TASK-015). */
export async function setNickRequestDiscordMessageId(db: Database, requestId: string, messageId: string | null): Promise<void> {
  await db.update(nickRequests).set({ discordMessageId: messageId }).where(eq(nickRequests.id, requestId));
}

export interface NickRequestEmbedData {
  request: NickRequest;
  requester: { discordId: string; gameNick: string | null };
  decider: { discordId: string } | null;
  referrer: NickRequestReferrer | null;
}

/** Pedido pelo id, sem travar (a decisão de nick consulta a grafia oficial antes da transação, TASK-118). */
export async function getNickRequest(db: Database, requestId: string): Promise<NickRequest | null> {
  const [row] = await db.select().from(nickRequests).where(eq(nickRequests.id, requestId));
  return row ?? null;
}

/** Pedido com Discord id de quem pediu e de quem decidiu (montar/atualizar o embed da staff, TASK-015). */
export async function getNickRequestEmbedData(db: Database, requestId: string): Promise<NickRequestEmbedData | null> {
  const decider = alias(users, "decider");
  const referrer = alias(users, "referrer");
  const [row] = await db
    .select({
      request: nickRequests,
      requester: { discordId: users.discordId, gameNick: users.gameNick },
      deciderDiscordId: decider.discordId,
      referrer: { id: referrer.id, discordId: referrer.discordId, name: memberNick(referrer), gameNick: referrer.gameNick },
    })
    .from(nickRequests)
    .innerJoin(users, eq(users.id, nickRequests.userId))
    .leftJoin(decider, eq(decider.id, nickRequests.decidedBy))
    .leftJoin(referrer, eq(referrer.id, users.referredBy))
    .where(eq(nickRequests.id, requestId));
  if (!row) return null;
  return {
    request: row.request,
    requester: row.requester,
    decider: row.deciderDiscordId ? { discordId: row.deciderDiscordId } : null,
    referrer: toReferrer(row.referrer),
  };
}

/** Quem indicou, ou null quando não há indicação gravada (o left join volta sem id). */
function toReferrer(row: { id: string | null; discordId: string | null; name: string | null; gameNick: string | null } | null): NickRequestReferrer | null {
  if (!row?.id || !row.discordId) return null;
  return { id: row.id, discordId: row.discordId, name: row.name, gameNick: row.gameNick };
}

export interface GameNickCorrection {
  /** Nick guardado antes (null = nunca teve). */
  before: string | null;
  /** Nick guardado depois da conferência (igual ao `before` quando nada mudou). */
  after: string | null;
  changed: boolean;
}

/**
 * Grava a grafia oficial de quem já tem nick (TASK-118, item 5). Só troca quando o guardado é o mesmo nick sem caixa
 * e o texto é diferente: letras diferentes nunca passam por aqui. A linha do usuário fica travada no SELECT, então duas
 * conferências simultâneas não confundem o "antes". null = usuário não existe.
 */
export async function correctGameNick(db: Database, userId: string, official: string): Promise<GameNickCorrection | null> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ gameNick: users.gameNick }).from(users).where(eq(users.id, userId)).for("update");
    if (!user) return null;
    const before = user.gameNick;
    const unchanged = { before, after: before, changed: false };
    if (!before || before === official || before.toLowerCase() !== official.toLowerCase()) return unchanged;
    const [row] = await tx
      .update(users)
      .set({ gameNick: official, updatedAt: sql`now()` })
      .where(and(eq(users.id, userId), sql`lower(${users.gameNick}) = lower(${official})`, sql`${users.gameNick} <> ${official}`))
      .returning({ gameNick: users.gameNick });
    return row ? { before, after: row.gameNick, changed: true } : unchanged;
  });
}

/** Quem tem nick e ainda está na guild, para a passada diária de conferência (TASK-118, item 6). Banido entra: o banco é corrigido. */
export async function listGameNicksToCheck(db: Database): Promise<{ userId: string; gameNick: string }[]> {
  const rows = await db
    .select({ userId: users.id, gameNick: users.gameNick })
    .from(users)
    .where(and(isNotNull(users.gameNick), ne(users.gameNick, ""), isNull(users.leftGuildAt)))
    .orderBy(asc(users.createdAt));
  return rows.map((r) => ({ userId: r.userId, gameNick: r.gameNick! }));
}

/** Pedido mais recente do usuário, se houver: a falha de apelido da correção precisa de um pedido (FK de nick_sync_failures). */
export async function latestNickRequestId(db: Database, userId: string): Promise<string | null> {
  const [row] = await db.select({ id: nickRequests.id }).from(nickRequests).where(eq(nickRequests.userId, userId)).orderBy(desc(nickRequests.createdAt)).limit(1);
  return row?.id ?? null;
}
