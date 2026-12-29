import { CAPABILITY_BY_NAME, CAPABILITY_SETS, type Role } from "@albion-hub/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { lockUsersForModeration } from "./bans-repo.js";
import type { BlacklistTx } from "./blacklist-repo.js";
import { roleEnum, userCapabilities, userRoles } from "./schema.js";

/**
 * Permissões gravadas por pessoa (TASK-052.02, PF1 a PF7). Este arquivo é o caminho único de leitura:
 * `loadAccess` é o que a API (sessão e guard), o bot e os serviços usam para decidir. Nada de cache (PF7).
 *
 * Quem lê aqui: qualquer transação ou a conexão do pool (`Reader`). Quem escreve: as travas de
 * `lockUsersForModeration` (bans-repo.ts), na mesma ordem de sempre, para não criar ciclo com banimento.
 */

/** Leitura serve tanto ao pool quanto a uma transação aberta. */
export type Reader = Database | BlacklistTx;

/** Capacidades que caller e staff dão quando marcados. Nada de nome solto: vem do catálogo de `shared`. */
export const CALLER_CAPABILITIES: readonly string[] = CAPABILITY_SETS.caller;

/** Papéis que são conjuntos prontos (PF3). `member` e `admin` não são conjunto: decidem por papel. */
export const CAPABILITY_ROLES = ["caller", "staff"] as const satisfies readonly Role[];
export type CapabilityRole = (typeof CAPABILITY_ROLES)[number];

export const isCapabilityRole = (role: Role): role is CapabilityRole => (CAPABILITY_ROLES as readonly string[]).includes(role);

/** Papéis e capacidades de uma pessoa, lidos do banco agora. Capacidade desconhecida passa, o CASL ignora. */
export interface Access {
  roles: Role[];
  capabilities: string[];
}

/** Nomes das capacidades gravadas para a pessoa, em ordem estável. Inclui nome desconhecido, de propósito. */
export async function readCapabilityNames(db: Reader, userId: string): Promise<string[]> {
  const rows = await db.select({ capability: userCapabilities.capability }).from(userCapabilities).where(eq(userCapabilities.userId, userId)).orderBy(asc(userCapabilities.capability));
  return rows.map((r) => r.capability);
}

/** Papéis e capacidades de uma pessoa. O único jeito de saber o que alguém pode, fora do CASL montado. */
export async function loadAccess(db: Reader, userId: string): Promise<Access> {
  // Uma consulta só, que funciona dentro de transação e fora dela: papéis e capacidades juntos.
  const rows = await db.execute<{ kind: "role" | "capability"; value: string }>(sql`
    select 'role' as kind, role::text as value from user_roles where user_id = ${userId}
    union all
    select 'capability' as kind, capability as value from user_capabilities where user_id = ${userId}`);
  const order = roleEnum.enumValues;
  const roles = rows
    .filter((r) => r.kind === "role")
    .map((r) => r.value as Role)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const capabilities = rows
    .filter((r) => r.kind === "capability")
    .map((r) => r.value)
    .sort();
  return { roles, capabilities };
}

/**
 * Quem, entre estes ids, é alvo protegido de banimento e de desbanimento (PF9, TASK-052.02 item 9): é admin,
 * ou tem alguma capacidade **conhecida** que não está no conjunto Caller. Nome desconhecido no banco não protege.
 * Uma consulta por tabela, para a lista de membros inteira.
 */
export async function protectedUserIds(db: Reader, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const admins = await db.select({ userId: userRoles.userId }).from(userRoles).where(and(inArray(userRoles.userId, [...ids]), eq(userRoles.role, "admin")));
  const caps = await db.select({ userId: userCapabilities.userId, capability: userCapabilities.capability }).from(userCapabilities).where(inArray(userCapabilities.userId, [...ids]));
  const callerSet = new Set<string>(CALLER_CAPABILITIES);
  const out = new Set(admins.map((a) => a.userId));
  for (const { userId, capability } of caps) if (CAPABILITY_BY_NAME.has(capability) && !callerSet.has(capability)) out.add(userId);
  return out;
}

/** Alvo protegido de um só usuário (`protectedUserIds` com um id). */
export async function isProtectedTarget(db: Reader, userId: string): Promise<boolean> {
  return (await protectedUserIds(db, [userId])).has(userId);
}

/** Nomes do conjunto de um papel de capacidade. Quem chama garante que é `caller` ou `staff`. */
export const capabilitySetOf = (role: CapabilityRole): readonly string[] => CAPABILITY_SETS[role];

/**
 * Capacidades do conjunto de um papel que o **outro** conjunto marcado ainda dá. Remover caller de quem
 * também é staff não tira `splits:paid-in-game`, que o staff continua dando (AC9).
 */
export async function capabilitiesKeptByOtherMarks(tx: BlacklistTx, userId: string, removing: CapabilityRole): Promise<Set<string>> {
  const marks = await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, userId));
  const kept = new Set<string>();
  for (const { role } of marks) {
    if (role === removing || !isCapabilityRole(role)) continue;
    for (const name of capabilitySetOf(role)) kept.add(name);
  }
  return kept;
}

/**
 * A marca `caller` ou `staff` fica presente só quando a pessoa tem o conjunto inteiro (TASK-052.03). Ela é
 * exibição: quem decide acesso é a capacidade. Sem o conjunto completo, a marca sai, para o painel não dizer
 * "Staff" de quem tirou uma caixa. Na mesma transação do PUT, e sem publicar nada à parte.
 */
async function syncCapabilityMarks(tx: BlacklistTx, input: ReplaceCapabilitiesInput, wanted: ReadonlySet<string>, now: Date): Promise<void> {
  for (const role of CAPABILITY_ROLES) {
    const complete = capabilitySetOf(role).every((name) => wanted.has(name));
    if (complete) {
      await tx
        .insert(userRoles)
        .values({ userId: input.userId, role, grantedBy: input.actorId, grantedAt: now })
        .onConflictDoNothing();
    } else {
      await tx.delete(userRoles).where(and(eq(userRoles.userId, input.userId), eq(userRoles.role, role)));
    }
  }
}

export interface ReplaceCapabilitiesInput {
  userId: string;
  actorId: string;
  /** Conjunto inteiro desejado. Quem chama valida os nomes contra o catálogo antes (400 com o nome). */
  capabilities: readonly string[];
  now?: Date;
}

export type ReplaceCapabilitiesResult =
  | { ok: true; added: string[]; removed: string[] }
  | { ok: false; reason: "not_found" | "not_member" };

/**
 * Substitui o conjunto de capacidades de uma pessoa (PF1, PF5). Uma transação, com as linhas de `users`
 * travadas pela mesma trava de banir: duas gravações concorrentes se enxergam e a última vale inteira, sem
 * mistura. Quem não tem papel `member` não recebe nada (409 na rota): base do membro é o que liga a pessoa.
 * Devolve só o que de fato entrou e saiu; sem mudança, `added` e `removed` vêm vazios e nada é gravado.
 */
export async function replaceCapabilities(db: Database, input: ReplaceCapabilitiesInput): Promise<ReplaceCapabilitiesResult> {
  const now = input.now ?? new Date();
  const wanted = new Set(input.capabilities);
  return db.transaction(async (tx): Promise<ReplaceCapabilitiesResult> => {
    const { rows } = await lockUsersForModeration(tx, [input.actorId, input.userId]);
    if (!rows.has(input.userId)) return { ok: false, reason: "not_found" };
    const [member] = await tx
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(and(eq(userRoles.userId, input.userId), eq(userRoles.role, "member")));
    if (!member) return { ok: false, reason: "not_member" };

    const current = new Set(await readCapabilityNames(tx, input.userId));
    const added = [...wanted].filter((name) => !current.has(name)).sort();
    const removed = [...current].filter((name) => !wanted.has(name)).sort();
    if (removed.length > 0) {
      await tx.delete(userCapabilities).where(and(eq(userCapabilities.userId, input.userId), inArray(userCapabilities.capability, removed)));
    }
    if (added.length > 0) {
      await tx.insert(userCapabilities).values(added.map((capability) => ({ userId: input.userId, capability, grantedBy: input.actorId, grantedAt: now })));
    }
    if (added.length > 0 || removed.length > 0) await syncCapabilityMarks(tx, input, wanted, now);
    return { ok: true, added, removed };
  });
}
