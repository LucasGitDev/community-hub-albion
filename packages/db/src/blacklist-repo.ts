import {
  matchBlacklistEntries,
  normalizeBlacklistName,
  normalizeBlacklistIdentifier,
  type BlacklistIdentifierKind,
  type BlacklistMatchBy,
  type BlacklistOrigin,
} from "@albion-hub/shared";
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import type { Database } from "./client.js";
import * as schema from "./schema.js";
import { blacklistEntries, blacklistIdentifiers, userRoles, users } from "./schema.js";

/**
 * Blacklist de pessoas (TASK-114.01). Acesso a dados e as travas; as regras de validação e de coincidência
 * moram no shared, e quem chama com permissão e com a resposta HTTP é o serviço.
 *
 * ORDEM DE TRAVAS (sempre nesta ordem, para não criar deadlock):
 *   1. `users`: banir e desbanir travam ator, alvo e **todos os admins** numa consulta só, em ordem de id
 *      (`lockUsersForModeration`, em bans-repo.ts). Sem isso, dois banimentos de admins se cruzam (A segura A e
 *      quer B, B segura B e quer A). Os outros caminhos desta blacklist travam só o ator (`lockActorUser`): o ator
 *      pega FOR UPDATE se for admin, FOR KEY SHARE se não, porque `created_by` e `removed_by` são FK para `users`;
 *   2. chaves consultivas de identificador (`pg_advisory_xact_lock`), em ordem fixa (chave textual ordenada);
 *   3. linhas de `blacklist_entries`, em ordem de id, FOR UPDATE;
 *   4. linhas de `blacklist_identifiers` (efeito das escritas acima).
 * Quem escreve identificador pega a chave consultiva ANTES da entrada, então duas escritas do mesmo valor
 * (dois banimentos, um banimento e um cadastro manual, duas edições) se encontram na chave e não no índice único.
 * O índice único parcial continua como garantia final; a chave consultiva só evita a corrida que viraria erro 500.
 *
 * Coerência de `active`: o identificador copia o `active` da entrada pela FK composta
 * `(entry_id, active) → blacklist_entries(id, active) ON UPDATE CASCADE`. Tirar a entrada (`active = false`) desativa
 * os identificadores no mesmo UPDATE, e o banco recusa identificador ativo em entrada tirada.
 */

export type BlacklistTx = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Banco ou transação: as leituras aceitam os dois. */
type Exec = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;

type EntryRecord = typeof blacklistEntries.$inferSelect;
type IdentifierRecord = typeof blacklistIdentifiers.$inferSelect;

export interface IdentifierRow {
  id: string;
  entryId: string;
  active: boolean;
  kind: BlacklistIdentifierKind;
  value: string;
  normalizedValue: string;
  createdAt: Date;
}

export interface EntryRow extends Omit<EntryRecord, "origin"> {
  origin: BlacklistOrigin;
  identifiers: IdentifierRow[];
}

/** Identificador já normalizado, pronto para gravar. */
export interface IdentifierKey {
  kind: BlacklistIdentifierKind;
  value: string;
  normalizedValue: string;
}

export interface IdentifierConflict {
  kind: BlacklistIdentifierKind;
  value: string;
  entryId: string;
  entryName: string;
}

const keyText = (kind: string, normalizedValue: string) => `blacklist:${kind}:${normalizedValue}`;

/**
 * Trava só o ator (caminhos de cadastro e edição, que não mexem em outros usuários). Banir e desbanir não usam
 * esta função: travam o conjunto de admins com `lockUsersForModeration`. Admin pega FOR UPDATE, porque o
 * banimento trava os admins com FOR UPDATE: um KEY SHARE seguido de FOR UPDATE na mesma linha, em duas transações,
 * vira deadlock de atualização. Os demais pegam KEY SHARE, que só barra quem quer mudar a linha.
 */
export async function lockActorUser(tx: BlacklistTx, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const [admin] = await tx.select({ userId: userRoles.userId }).from(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.role, "admin")));
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(admin ? "update" : "key share");
}

/** Chaves consultivas dos identificadores, em ordem fixa (a mesma em todas as transações). */
export async function lockIdentifierKeys(tx: BlacklistTx, keys: readonly IdentifierKey[]): Promise<void> {
  const texts = [...new Set(keys.map((k) => keyText(k.kind, k.normalizedValue)))].sort();
  for (const text of texts) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${text}, 0))`);
  }
}

function keyMatch(keys: readonly { kind: string; normalizedValue: string }[]): SQL | undefined {
  if (keys.length === 0) return undefined;
  return or(...keys.map((k) => and(eq(blacklistIdentifiers.kind, k.kind as BlacklistIdentifierKind), eq(blacklistIdentifiers.normalizedValue, k.normalizedValue))));
}

function toIdentifier(row: IdentifierRecord): IdentifierRow {
  return { id: row.id, entryId: row.entryId, active: row.active, kind: row.kind, value: row.value, normalizedValue: row.normalizedValue, createdAt: row.createdAt };
}

function toEntry(row: EntryRecord, identifiers: IdentifierRecord[]): EntryRow {
  return { ...row, origin: row.origin, identifiers: identifiers.map(toIdentifier) };
}

/** Identificadores de um conjunto de entradas, do mais antigo ao mais novo. */
async function loadIdentifiers(exec: Exec, entryIds: readonly string[]): Promise<Map<string, IdentifierRecord[]>> {
  const out = new Map<string, IdentifierRecord[]>();
  if (entryIds.length === 0) return out;
  const rows = await exec
    .select()
    .from(blacklistIdentifiers)
    .where(entryIds.length === 1 ? eq(blacklistIdentifiers.entryId, entryIds[0]!) : inArray(blacklistIdentifiers.entryId, [...entryIds]))
    .orderBy(asc(blacklistIdentifiers.createdAt), asc(blacklistIdentifiers.id));
  for (const row of rows) {
    const list = out.get(row.entryId) ?? [];
    list.push(row);
    out.set(row.entryId, list);
  }
  return out;
}

async function loadEntriesWith(exec: Exec, entries: EntryRecord[]): Promise<EntryRow[]> {
  const byEntry = await loadIdentifiers(
    exec,
    entries.map((e) => e.id),
  );
  return entries.map((e) => toEntry(e, byEntry.get(e.id) ?? []));
}

/** Entrada com identificadores, ativa ou não. `null` se não existe. */
export async function getBlacklistEntry(db: Database, entryId: string): Promise<EntryRow | null> {
  const [row] = await db.select().from(blacklistEntries).where(eq(blacklistEntries.id, entryId));
  if (!row) return null;
  return (await loadEntriesWith(db, [row]))[0] ?? null;
}

/**
 * Conflitos de identificador ATIVO em outra entrada que não a `exceptEntryId` (cadastro e edição recusam com 409).
 * Quem chama precisa ter as chaves consultivas dos valores pedidos.
 */
async function findActiveConflicts(tx: BlacklistTx, keys: readonly IdentifierKey[], exceptEntryId: string | null): Promise<IdentifierConflict[]> {
  const match = keyMatch(keys);
  if (!match) return [];
  const rows = await tx
    .select({ identifier: blacklistIdentifiers, entry: blacklistEntries })
    .from(blacklistIdentifiers)
    .innerJoin(blacklistEntries, eq(blacklistEntries.id, blacklistIdentifiers.entryId))
    .where(and(match, eq(blacklistIdentifiers.active, true), exceptEntryId ? sql`${blacklistIdentifiers.entryId} <> ${exceptEntryId}` : undefined));
  return rows.map((r) => ({ kind: r.identifier.kind, value: r.identifier.value, entryId: r.entry.id, entryName: r.entry.displayName }));
}

export interface CreateManualEntryInput {
  actorId: string;
  displayName: string;
  publicText: string | null;
  internalNote: string | null;
  identifiers: IdentifierKey[];
}

export type CreateManualEntryResult = { ok: true; entry: EntryRow } | { ok: false; reason: "conflict"; conflicts: IdentifierConflict[] };

/** Cadastro manual (BL8). Uma transação: chaves consultivas, conferência de conflito, entrada e identificadores. */
export async function createManualEntry(db: Database, input: CreateManualEntryInput): Promise<CreateManualEntryResult> {
  return db.transaction(async (tx) => {
    await lockActorUser(tx, input.actorId);
    await lockIdentifierKeys(tx, input.identifiers);
    const conflicts = await findActiveConflicts(tx, input.identifiers, null);
    if (conflicts.length > 0) return { ok: false, reason: "conflict", conflicts };
    const [row] = await tx
      .insert(blacklistEntries)
      .values({ displayName: input.displayName, publicText: input.publicText, internalNote: input.internalNote, origin: "manual", createdByUserId: input.actorId, updatedByUserId: input.actorId })
      .returning();
    const identifiers = await tx
      .insert(blacklistIdentifiers)
      .values(input.identifiers.map((i) => ({ entryId: row!.id, active: true, kind: i.kind, value: i.value, normalizedValue: i.normalizedValue })))
      .returning();
    return { ok: true, entry: toEntry(row!, identifiers) };
  });
}

export interface EditEntryInput {
  entryId: string;
  actorId: string;
  displayName?: string;
  publicText?: string | null;
  internalNote?: string | null;
  addIdentifiers?: IdentifierKey[];
  removeIdentifierIds?: string[];
}

export type EditEntryResult =
  | { ok: true; before: EntryRow; after: EntryRow; added: IdentifierRow[]; removed: IdentifierRow[] }
  | { ok: false; reason: "not_found" | "removed" | "unknown_identifier" | "same_identifier_in_both_lists" | "last_identifier" | "protected_target"; }
  | { ok: false; reason: "conflict"; conflicts: IdentifierConflict[] };

/**
 * Edita a entrada (BL8): nome, mural, nota e identificadores, tudo na mesma transação. Entrada tirada não edita.
 * Nunca fica sem identificador: a conta é feita depois de aplicar as tiradas e as inclusões.
 */
export async function editEntry(db: Database, input: EditEntryInput): Promise<EditEntryResult> {
  const adds = input.addIdentifiers ?? [];
  const removeIds = input.removeIdentifierIds ?? [];
  return db.transaction(async (tx): Promise<EditEntryResult> => {
    await lockActorUser(tx, input.actorId);
    // Leitura sem trava só para saber se existe e se está ativa antes de pegar as chaves consultivas.
    const [pre] = await tx.select({ id: blacklistEntries.id, active: blacklistEntries.active }).from(blacklistEntries).where(eq(blacklistEntries.id, input.entryId));
    if (!pre) return { ok: false, reason: "not_found" };
    if (!pre.active) return { ok: false, reason: "removed" };
    await lockIdentifierKeys(tx, adds);

    const [locked] = await tx.select().from(blacklistEntries).where(eq(blacklistEntries.id, input.entryId)).for("update");
    if (!locked) return { ok: false, reason: "not_found" };
    if (!locked.active) return { ok: false, reason: "removed" };
    // Nota e identificadores de entrada de staff ou admin são de admin: quem não é admin não apaga nem troca.
    const touchesProtected = input.internalNote !== undefined || removeIds.length > 0;
    if (touchesProtected && (await protectedFromActor(tx, input.actorId, locked.linkedUserId))) return { ok: false, reason: "protected_target" };
    const current = (await loadIdentifiers(tx, [input.entryId])).get(input.entryId) ?? [];
    const removed = current.filter((i) => removeIds.includes(i.id));
    if (removed.length !== new Set(removeIds).size) return { ok: false, reason: "unknown_identifier" };
    if (removed.some((r) => adds.some((a) => a.kind === r.kind && a.normalizedValue === r.normalizedValue))) {
      return { ok: false, reason: "same_identifier_in_both_lists" };
    }
    const remaining = current.filter((i) => !removed.includes(i));
    const added = adds.filter((a) => !remaining.some((r) => r.kind === a.kind && r.normalizedValue === a.normalizedValue));
    if (remaining.length + added.length === 0) return { ok: false, reason: "last_identifier" };
    const conflicts = await findActiveConflicts(tx, added, input.entryId);
    if (conflicts.length > 0) return { ok: false, reason: "conflict", conflicts };

    const before = toEntry(locked, current);
    if (removed.length > 0) await tx.delete(blacklistIdentifiers).where(inArray(blacklistIdentifiers.id, removed.map((r) => r.id)));
    const addedRows =
      added.length > 0
        ? await tx
            .insert(blacklistIdentifiers)
            .values(added.map((a) => ({ entryId: input.entryId, active: true, kind: a.kind, value: a.value, normalizedValue: a.normalizedValue })))
            .returning()
        : [];
    const patch: Partial<EntryRecord> = { updatedAt: new Date(), updatedByUserId: input.actorId };
    if (input.displayName !== undefined) patch.displayName = input.displayName;
    if (input.publicText !== undefined) patch.publicText = input.publicText;
    if (input.internalNote !== undefined) patch.internalNote = input.internalNote;
    await tx.update(blacklistEntries).set(patch).where(eq(blacklistEntries.id, input.entryId));
    const [updated] = await tx.select().from(blacklistEntries).where(eq(blacklistEntries.id, input.entryId));
    const after = toEntry(updated!, (await loadIdentifiers(tx, [input.entryId])).get(input.entryId) ?? []);
    return { ok: true, before, after, added: addedRows.map(toIdentifier), removed: removed.map(toIdentifier) };
  });
}

export type RemoveEntryResult =
  | { ok: true; entry: EntryRow }
  | { ok: false; reason: "not_found" | "already_removed" | "protected_target" | "still_banned" };

/**
 * Hierarquia da blacklist (TASK-114.01): entrada vinculada a alguém da staff ou admin só é mexida por admin.
 * Vale para qualquer origem, e é lida depois de travar a entrada. Sem vínculo, não há proteção.
 */
async function protectedFromActor(tx: BlacklistTx, actorId: string, linkedUserId: string | null): Promise<boolean> {
  if (!linkedUserId) return false;
  const [actorIsAdmin] = await tx.select({ userId: userRoles.userId }).from(userRoles).where(and(eq(userRoles.userId, actorId), eq(userRoles.role, "admin")));
  if (actorIsAdmin) return false;
  const targetRoles = await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, linkedUserId));
  return targetRoles.some((r) => r.role === "staff" || r.role === "admin");
}

/**
 * Tira a entrada (BL8). Não apaga: `active = false`, com quem tirou e quando. Recusas, nesta ordem:
 * - entrada vinculada a alguém da staff ou admin, por quem não é admin: `protected_target` (BL3, hierarquia);
 * - entrada vinculada a alguém ainda banido: `still_banned` (é preciso desbanir antes).
 */
export async function removeEntry(db: Database, input: { entryId: string; actorId: string }): Promise<RemoveEntryResult> {
  return db.transaction(async (tx): Promise<RemoveEntryResult> => {
    await lockActorUser(tx, input.actorId);
    const [locked] = await tx.select().from(blacklistEntries).where(eq(blacklistEntries.id, input.entryId)).for("update");
    if (!locked) return { ok: false, reason: "not_found" };
    if (!locked.active) return { ok: false, reason: "already_removed" };
    if (await protectedFromActor(tx, input.actorId, locked.linkedUserId)) return { ok: false, reason: "protected_target" };
    // Entrada vinculada a alguém banido agora, de qualquer origem, não sai: a pessoa sairia da lista ainda banida.
    if (locked.linkedUserId) {
      const [linked] = await tx.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, locked.linkedUserId));
      if (linked?.bannedAt) return { ok: false, reason: "still_banned" };
    }
    const [row] = await tx
      .update(blacklistEntries)
      .set({ active: false, removedAt: new Date(), removedByUserId: input.actorId, updatedAt: new Date(), updatedByUserId: input.actorId })
      .where(eq(blacklistEntries.id, input.entryId))
      .returning();
    return { ok: true, entry: toEntry(row!, (await loadIdentifiers(tx, [input.entryId])).get(input.entryId) ?? []) };
  });
}

export interface ListBlacklistQuery {
  /** Texto de busca: nome (sem caixa nem acento) ou qualquer identificador. */
  q?: string;
  status: "active" | "removed" | "all";
  /** Id da última linha da página anterior. A comparação é feita no banco, pela tupla (created_at, id) dessa linha. */
  cursor?: string;
  limit: number;
}

/** Lista paginada, mais recentes primeiro. Busca por nome ou por qualquer identificador (ativo ou tirado). */
export async function listBlacklistEntries(db: Database, query: ListBlacklistQuery): Promise<{ entries: EntryRow[]; nextCursor: string | null }> {
  const conditions: (SQL | undefined)[] = [];
  if (query.status === "active") conditions.push(eq(blacklistEntries.active, true));
  if (query.status === "removed") conditions.push(eq(blacklistEntries.active, false));
  // Mesma normalização de nome para o texto digitado; ids e @ entram pela forma normalizada (caixa e @ fora).
  const term = query.q ? normalizeBlacklistName(query.q).replace(/^@+/, "").trim() : "";
  if (term !== "") {
    conditions.push(
      or(
        sql`strpos(blacklist_normalize_identifier('common_nick', ${blacklistEntries.displayName}), ${term}) > 0`,
        sql`exists (select 1 from ${blacklistIdentifiers} i where i.entry_id = ${blacklistEntries.id} and strpos(lower(i.normalized_value), ${term}) > 0)`,
      ),
    );
  }
  if (query.cursor) {
    // Precisão de microssegundo do banco: o cursor é só o id, e a comparação com a linha dele é feita aqui.
    conditions.push(sql`(${blacklistEntries.createdAt}, ${blacklistEntries.id}) < (select c.created_at, c.id from blacklist_entries c where c.id = ${query.cursor})`);
  }
  const rows = await db
    .select()
    .from(blacklistEntries)
    .where(and(...conditions.filter((c): c is SQL => c !== undefined)))
    .orderBy(desc(blacklistEntries.createdAt), desc(blacklistEntries.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    entries: await loadEntriesWith(db, page),
    nextCursor: rows.length > query.limit && last ? last.id : null,
  };
}

/**
 * Todas as entradas ativas, com os identificadores, para o mural do Discord (TASK-114.03). SEM paginação de propósito:
 * o mural reconcilia a lista inteira com o canal, e uma página parcial faria a sincronização apagar mensagens válidas.
 */
export async function listActiveEntriesForMural(db: Database): Promise<EntryRow[]> {
  const rows = await db.select().from(blacklistEntries).where(eq(blacklistEntries.active, true)).orderBy(asc(blacklistEntries.createdAt), asc(blacklistEntries.id));
  return loadEntriesWith(db, rows);
}

/** Por onde uma pessoa coincide com uma entrada ativa, e qual identificador da entrada casou (a 114.04 usa). */
export interface BlacklistHit {
  entry: EntryRow;
  matchedBy: BlacklistMatchBy;
  identifier: { kind: BlacklistIdentifierKind; value: string };
}

export interface BlacklistPersonInput {
  playerId?: string | null;
  discordId?: string | null;
  discordHandle?: string | null;
  names?: readonly (string | null | undefined)[];
}

/** Coincidência de uma pessoa com as entradas ativas (BL4). Só leitura. */
export async function findBlacklistMatches(db: Database, person: BlacklistPersonInput): Promise<BlacklistHit[]> {
  const names = (person.names ?? []).filter((n): n is string => typeof n === "string" && n.trim() !== "");
  const keys: { kind: string; normalizedValue: string }[] = [];
  const add = (kind: BlacklistIdentifierKind, raw: string | null | undefined) => {
    if (!raw) return;
    const normalizedValue = normalizeBlacklistIdentifier(kind, raw);
    if (normalizedValue !== "") keys.push({ kind, normalizedValue });
  };
  add("player_id", person.playerId);
  add("discord_id", person.discordId);
  add("discord_handle", person.discordHandle);
  for (const name of names) {
    add("game_nick", name);
    add("common_nick", name);
  }
  const match = keyMatch(keys);
  if (!match) return [];
  const found = await db
    .selectDistinct({ id: blacklistEntries.id })
    .from(blacklistEntries)
    .innerJoin(blacklistIdentifiers, eq(blacklistIdentifiers.entryId, blacklistEntries.id))
    .where(and(eq(blacklistEntries.active, true), eq(blacklistIdentifiers.active, true), match));
  if (found.length === 0) return [];
  const candidates = await db.select().from(blacklistEntries).where(inArray(blacklistEntries.id, found.map((f) => f.id)));
  const withIdentifiers = await loadEntriesWith(db, candidates);
  const matches = matchBlacklistEntries(
    { playerId: person.playerId, discordId: person.discordId, discordHandle: person.discordHandle, names },
    withIdentifiers.map((e) => ({ ...e, aliases: e.identifiers.map((i) => ({ kind: i.kind, normalizedValue: i.normalizedValue })) })),
  );
  const nameValues = new Set(names.map((n) => normalizeBlacklistName(n)));
  return matches.map(({ entry, matchedBy }) => {
    const pick = (kind: BlacklistIdentifierKind) => entry.identifiers.find((i) => i.kind === kind)!;
    const identifier =
      matchedBy === "name"
        ? entry.identifiers.find((i) => (i.kind === "game_nick" || i.kind === "common_nick") && nameValues.has(i.normalizedValue))!
        : pick(matchedBy);
    return { entry, matchedBy, identifier: { kind: identifier.kind, value: identifier.value } };
  });
}

/** Rótulo dos identificadores na nota interna (o que ficou de fora). */
const LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "nick do jogo",
  common_nick: "apelido",
  discord_id: "id do Discord",
  discord_handle: "@ do Discord",
  player_id: "id no Albion",
};

/** Dados do banido que viram identificadores (BL2). Vazio normalizado não entra. */
export interface BanIdentity {
  gameNick: string | null;
  discordId: string;
  discordUsername: string;
  albionPlayerId: string | null;
}

export interface ApplyBanInput {
  userId: string;
  actorId: string;
  bannedAt: Date;
  reason: string;
  publicText: string | null;
  identity: BanIdentity;
}

/** O que o banimento fez com a blacklist. `leftOut` é o que ficou de fora, para a nota e a timeline. */
export interface BanBlacklistOutcome {
  action: "created" | "completed" | "none";
  entryId: string | null;
  displayName: string | null;
  leftOut: string[];
}

/** Nome de exibição do banimento: o primeiro valor não vazio depois de trim (nick, @ do Discord, id). Nunca vazio. */
export function banDisplayName(identity: BanIdentity): string {
  const handle = identity.discordUsername.trim().replace(/^@+/, "").trim();
  const candidates = [identity.gameNick?.trim() ?? "", handle ? `@${handle}` : "", identity.discordId.trim()];
  const first = candidates.find((c) => c !== "") ?? identity.discordId;
  return first.slice(0, 100);
}

function banIdentifiers(identity: BanIdentity): IdentifierKey[] {
  const raw: { kind: BlacklistIdentifierKind; value: string | null }[] = [
    { kind: "player_id", value: identity.albionPlayerId },
    { kind: "discord_id", value: identity.discordId },
    { kind: "discord_handle", value: identity.discordUsername },
    { kind: "game_nick", value: identity.gameNick },
  ];
  const seen = new Set<string>();
  const out: IdentifierKey[] = [];
  for (const { kind, value } of raw) {
    if (!value) continue;
    const normalizedValue = normalizeBlacklistIdentifier(kind, value);
    if (normalizedValue === "" || seen.has(`${kind}\u0000${normalizedValue}`)) continue;
    seen.add(`${kind}\u0000${normalizedValue}`);
    out.push({ kind, value: value.trim(), normalizedValue });
  }
  return out;
}

/**
 * Banimento na blacklist (BL2, BL4). Chamada DENTRO da transação do banimento, depois de `users` estar travado.
 * - Coincidência pela regra BL4 (`matchBlacklistEntries`). Se mais de uma entrada casa, junta à de id forte
 *   (senão à mais antiga) e registra as outras como "ficou de fora".
 * - Entrada que casa é COMPLETADA: ganha os identificadores que faltam e o vínculo com o usuário; origem, nota e
 *   mural existentes ficam como estão, e o motivo entra na nota.
 * - Sem coincidência, cria entrada de origem `ban` com o motivo como nota interna e mural nulo.
 * - Identificador que já está em outra entrada ativa não é movido: fica de fora e vai para a nota.
 */
export async function applyBanToBlacklist(tx: BlacklistTx, input: ApplyBanInput): Promise<BanBlacklistOutcome> {
  const keys = banIdentifiers(input.identity);
  // Coincidência por nome vale para game_nick e common_nick: a busca e as chaves cobrem os dois tipos.
  const searchKeys = keys.flatMap((k) => (k.kind === "game_nick" ? [k, { ...k, kind: "common_nick" as const }] : [k]));
  await lockIdentifierKeys(tx, searchKeys);
  const candidateIds = searchKeys.length === 0 ? [] : (
    await tx
      .selectDistinct({ id: blacklistEntries.id })
      .from(blacklistEntries)
      .innerJoin(blacklistIdentifiers, eq(blacklistIdentifiers.entryId, blacklistEntries.id))
      .where(and(eq(blacklistEntries.active, true), eq(blacklistIdentifiers.active, true), keyMatch(searchKeys)))
  ).map((r) => r.id);
  // Ordem de id para travar as entradas: dois banimentos que tocam as mesmas entradas nunca se cruzam.
  const locked = candidateIds.length === 0 ? [] : await tx.select().from(blacklistEntries).where(and(inArray(blacklistEntries.id, candidateIds), eq(blacklistEntries.active, true))).orderBy(asc(blacklistEntries.id)).for("update");
  const candidates = await loadEntriesWith(tx, locked);

  const matches = matchBlacklistEntries(
    { playerId: input.identity.albionPlayerId, discordId: input.identity.discordId, discordHandle: input.identity.discordUsername, names: [input.identity.gameNick] },
    candidates.map((e) => ({ ...e, aliases: e.identifiers.map((i) => ({ kind: i.kind, normalizedValue: i.normalizedValue })) })),
  );
  const strong = (m: { matchedBy: BlacklistMatchBy }) => m.matchedBy === "player_id" || m.matchedBy === "discord_id";
  const ordered = [...matches].sort((a, b) => Number(strong(b)) - Number(strong(a)) || a.entry.createdAt.getTime() - b.entry.createdAt.getTime() || a.entry.id.localeCompare(b.entry.id));
  const chosen = ordered[0]?.entry;
  const leftOut: string[] = [];
  for (const other of ordered.slice(1)) {
    leftOut.push(`entrada "${other.entry.displayName}" (${other.entry.id}) também casa, mas não foi juntada; ficou separada`);
  }

  const belongsElsewhere = (key: IdentifierKey, except: string | null) =>
    candidates.find((e) => e.id !== except && e.identifiers.some((i) => i.kind === key.kind && i.normalizedValue === key.normalizedValue));

  if (chosen) {
    const toAdd: IdentifierKey[] = [];
    for (const key of keys) {
      if (chosen.identifiers.some((i) => i.kind === key.kind && i.normalizedValue === key.normalizedValue)) continue;
      const other = belongsElsewhere(key, chosen.id);
      if (other) {
        leftOut.push(`${LABEL[key.kind]} ${key.value} já está na entrada "${other.displayName}" (${other.id}); ficou de fora`);
        continue;
      }
      toAdd.push(key);
    }
    if (toAdd.length > 0) {
      await tx.insert(blacklistIdentifiers).values(toAdd.map((k) => ({ entryId: chosen.id, active: true, kind: k.kind, value: k.value, normalizedValue: k.normalizedValue })));
    }
    // Vínculo e mural são decididos antes da nota, para que tudo que ficou de fora entre nela.
    const patch: Partial<EntryRecord> = { updatedAt: new Date(), updatedByUserId: input.actorId };
    if (chosen.linkedUserId === null) patch.linkedUserId = input.userId;
    else if (chosen.linkedUserId !== input.userId) leftOut.push(`entrada já vinculada a outro usuário do painel; o vínculo não foi trocado`);
    if (chosen.publicText === null && input.publicText) patch.publicText = input.publicText;
    else if (input.publicText && input.publicText !== chosen.publicText)
      leftOut.push(`texto do mural informado no banimento não foi aplicado, porque a entrada já tem outro texto: "${input.publicText}"`);
    // A nota é montada por último: ela carrega tudo que ficou de fora deste banimento.
    patch.internalNote = [chosen.internalNote, `Banido em ${input.bannedAt.toISOString()}. Motivo: ${input.reason}`, ...(leftOut.length ? [`Ficou de fora deste banimento:\n${leftOut.map((l) => `- ${l}`).join("\n")}`] : [])]
      .filter((p): p is string => typeof p === "string" && p !== "")
      .join("\n\n");
    await tx.update(blacklistEntries).set(patch).where(eq(blacklistEntries.id, chosen.id));
    return { action: "completed", entryId: chosen.id, displayName: chosen.displayName, leftOut };
  }

  const free = keys.filter((key) => {
    const other = belongsElsewhere(key, null);
    if (other) leftOut.push(`${LABEL[key.kind]} ${key.value} já está na entrada "${other.displayName}" (${other.id}); ficou de fora`);
    return !other;
  });
  if (free.length === 0) return { action: "none", entryId: null, displayName: null, leftOut };
  const displayName = banDisplayName(input.identity);
  const note = [`Banido. Motivo: ${input.reason}`, ...(leftOut.length ? [`Ficou de fora deste banimento:\n${leftOut.map((l) => `- ${l}`).join("\n")}`] : [])].join("\n\n");
  const [created] = await tx
    .insert(blacklistEntries)
    .values({
      displayName,
      publicText: input.publicText,
      internalNote: note,
      origin: "ban",
      linkedUserId: input.userId,
      banEpisodeAt: input.bannedAt,
      createdByUserId: input.actorId,
      updatedByUserId: input.actorId,
    })
    .returning();
  await tx.insert(blacklistIdentifiers).values(free.map((k) => ({ entryId: created!.id, active: true, kind: k.kind, value: k.value, normalizedValue: k.normalizedValue })));
  return { action: "created", entryId: created!.id, displayName, leftOut };
}

/**
 * Desbanimento (BL3): tira só as entradas de origem `ban` criadas por ESTE banimento (`ban_episode_at`).
 * Entrada manual, mesmo completada pelo banimento, continua. Chamada dentro da transação do desbanimento.
 */
export async function removeBanEntries(tx: BlacklistTx, input: { userId: string; actorId: string | null; bannedAt: Date }): Promise<EntryRow[]> {
  const rows = await tx
    .select()
    .from(blacklistEntries)
    .where(and(eq(blacklistEntries.origin, "ban"), eq(blacklistEntries.linkedUserId, input.userId), eq(blacklistEntries.banEpisodeAt, input.bannedAt), eq(blacklistEntries.active, true)))
    .orderBy(asc(blacklistEntries.id))
    .for("update");
  if (rows.length === 0) return [];
  const now = new Date();
  const removed = await tx
    .update(blacklistEntries)
    .set({ active: false, removedAt: now, removedByUserId: input.actorId, updatedAt: now, updatedByUserId: input.actorId })
    .where(inArray(blacklistEntries.id, rows.map((r) => r.id)))
    .returning();
  return loadEntriesWith(tx, removed);
}

/** Usado pelo teste de paridade: a normalização em SQL, para comparar com a do shared. */
export async function normalizeInDatabase(db: Database, kind: BlacklistIdentifierKind, value: string): Promise<string | null> {
  const [row] = await db.execute<{ v: string | null }>(sql`select blacklist_normalize_identifier(${kind}, ${value}) as v`);
  return row?.v ?? null;
}

