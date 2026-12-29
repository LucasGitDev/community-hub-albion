import { z } from "zod";

/**
 * Blacklist de pessoas (TASK-114.01, decisões BL2 a BL4, BL7 e BL8 do doc-005). Lógica PURA (sem I/O):
 * tipos de identificador, normalização, contratos de entrada (zod) e a regra de COINCIDÊNCIA de uma
 * pessoa contra as entradas. Portada da tesouraria (TASK-250.01); o hub não tem "owner member" na entrada.
 *
 * Uma entrada é uma pessoa com N identificadores. A blacklist NÃO bloqueia nada: quem bloqueia é o
 * banimento. Aqui só se decide se uma pessoa coincide com uma entrada ativa.
 */

/**
 * Tipos de identificador de uma entrada:
 * - `game_nick`: nick do personagem no Albion (nome: casa sem caixa nem acento);
 * - `common_nick`: outro apelido pelo qual a pessoa é conhecida (nome);
 * - `discord_id`: snowflake do usuário no Discord (id FORTE);
 * - `discord_handle`: @ do Discord (username, mutável);
 * - `player_id`: id do jogador no Albion (id FORTE, sobrevive à troca de nick).
 */
export const BLACKLIST_IDENTIFIER_KINDS = ["game_nick", "common_nick", "discord_id", "discord_handle", "player_id"] as const;
export type BlacklistIdentifierKind = (typeof BLACKLIST_IDENTIFIER_KINDS)[number];

/** Kinds que são IDs fortes: casam sozinhos e, quando divergem da pessoa, vetam a coincidência por nome. */
export const BLACKLIST_ID_KINDS: readonly BlacklistIdentifierKind[] = ["player_id", "discord_id"];
/** Kinds de NOME (caixa e acento insensíveis): casam contra os nomes conhecidos da pessoa. */
export const BLACKLIST_NAME_KINDS: readonly BlacklistIdentifierKind[] = ["game_nick", "common_nick"];

/** `manual` = criada pela staff; `ban` = criada pelo banimento e tirada junto com o desbanimento. */
export const BLACKLIST_ORIGINS = ["manual", "ban"] as const;
export type BlacklistOrigin = (typeof BLACKLIST_ORIGINS)[number];

/** uuid em qualquer versão (o banco gera v4; o teste usa o mesmo formato). */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Limites de tamanho dos campos da entrada (zod e tela usam os mesmos). */
export const BLACKLIST_LIMITS = {
  displayName: 100,
  publicText: 500,
  internalNote: 2000,
  identifierValue: 200,
  identifiers: 50,
} as const;

/**
 * Normaliza um nome para comparação: sem acento (NFD sem marcas combinantes), minúsculo e sem espaço
 * das pontas. A versão SQL (`blacklist_normalize_identifier`, migration 0035) tem de dar o mesmo resultado.
 */
export function normalizeBlacklistName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/**
 * Normaliza o valor de um identificador para a coluna `normalized_value` (chave de unicidade e de coincidência):
 * - nomes: `normalizeBlacklistName`;
 * - `discord_handle`: sem espaço nas pontas, sem `@` inicial, minúsculo;
 * - ids: só espaço das pontas (a caixa é preservada).
 */
export function normalizeBlacklistIdentifier(kind: BlacklistIdentifierKind, value: string): string {
  switch (kind) {
    case "game_nick":
    case "common_nick":
      return normalizeBlacklistName(value);
    case "discord_handle":
      return value.trim().replace(/^@+/, "").trim().toLowerCase();
    case "discord_id":
    case "player_id":
      return value.trim();
  }
}

/** Um identificador como entra na API (antes de normalizar). Valor vazio depois de normalizar é recusado. */
export const blacklistIdentifierInputSchema = z
  .object({
    kind: z.enum(BLACKLIST_IDENTIFIER_KINDS, { message: "Tipo de identificador inválido." }),
    value: z
      .string()
      .trim()
      .min(1, "Informe o valor do identificador.")
      .max(BLACKLIST_LIMITS.identifierValue, `Identificador muito longo (máx. ${BLACKLIST_LIMITS.identifierValue}).`),
  })
  .refine((i) => normalizeBlacklistIdentifier(i.kind, i.value) !== "", { message: "Informe o valor do identificador." });
export type BlacklistIdentifierInput = z.infer<typeof blacklistIdentifierInputSchema>;

const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Informe o nome da pessoa.")
  .max(BLACKLIST_LIMITS.displayName, `O nome pode ter no máximo ${BLACKLIST_LIMITS.displayName} caracteres.`);

/** Texto do mural: vazio vira nulo (nada escolhido). */
const publicTextSchema = z
  .string()
  .trim()
  .max(BLACKLIST_LIMITS.publicText, `O texto do mural pode ter no máximo ${BLACKLIST_LIMITS.publicText} caracteres.`)
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null));

/** Nota interna: vazia vira nulo. Só aparece no painel, nunca no mural. */
const internalNoteSchema = z
  .string()
  .trim()
  .max(BLACKLIST_LIMITS.internalNote, `A nota pode ter no máximo ${BLACKLIST_LIMITS.internalNote} caracteres.`)
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null));

const identifierListSchema = z
  .array(blacklistIdentifierInputSchema)
  .min(1, "Informe ao menos um identificador.")
  .max(BLACKLIST_LIMITS.identifiers, `No máximo ${BLACKLIST_LIMITS.identifiers} identificadores.`);

/** Corpo do POST /api/admin/blacklist: nome e ≥1 identificador. Texto do mural e nota são opcionais. */
export const blacklistCreateBodySchema = z.object({
  displayName: displayNameSchema,
  publicText: publicTextSchema.optional().default(null),
  internalNote: internalNoteSchema.optional().default(null),
  identifiers: identifierListSchema,
});
export type BlacklistCreateBody = z.infer<typeof blacklistCreateBodySchema>;

/**
 * Corpo do PATCH /api/admin/blacklist/:id: nome, mural, nota, e adicionar ou tirar identificadores, tudo junto.
 * Tirar é por id do identificador. Pelo menos um campo.
 */
export const blacklistEditBodySchema = z
  .object({
    displayName: displayNameSchema.optional(),
    publicText: publicTextSchema.optional(),
    internalNote: internalNoteSchema.optional(),
    addIdentifiers: identifierListSchema.optional(),
    removeIdentifierIds: z.array(z.string().regex(UUID_PATTERN, "Identificador inválido.")).max(BLACKLIST_LIMITS.identifiers).optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Nada para alterar." });
export type BlacklistEditBody = z.infer<typeof blacklistEditBodySchema>;

/** Texto do mural que o banimento aceita, opcional. O motivo do banimento nunca vira mural sozinho (BL7). */
export const blacklistBanPublicTextSchema = publicTextSchema.optional().default(null);

/**
 * Remove duplicados de uma mesma requisição (mesmo kind e valor normalizado): o primeiro vence. Não é a
 * unicidade entre entradas (essa é do banco, e vira 409); evita só digitar o mesmo identificador duas vezes.
 */
export function dedupeBlacklistIdentifiers<T extends { kind: BlacklistIdentifierKind; value: string }>(
  identifiers: readonly T[],
): (T & { normalizedValue: string })[] {
  const seen = new Set<string>();
  const out: (T & { normalizedValue: string })[] = [];
  for (const identifier of identifiers) {
    const normalizedValue = normalizeBlacklistIdentifier(identifier.kind, identifier.value);
    const key = `${identifier.kind}\u0000${normalizedValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...identifier, normalizedValue });
  }
  return out;
}

/** Pessoa a checar contra a blacklist: qualquer combinação de identificadores conhecidos dela. */
export interface BlacklistActor {
  /** Id do jogador no Albion. */
  playerId?: string | null;
  discordId?: string | null;
  discordHandle?: string | null;
  /** Nomes conhecidos (nick do jogo, apelido...). Casam contra `game_nick` e `common_nick`. */
  names?: readonly (string | null | undefined)[];
}

/** Entrada candidata à coincidência: só o que a regra precisa. */
export interface BlacklistMatchCandidate {
  id: string;
  active: boolean;
  aliases: readonly { kind: BlacklistIdentifierKind; normalizedValue: string }[];
}

/** Por onde a entrada casou: id forte, @ do Discord ou nome. */
export type BlacklistMatchBy = "player_id" | "discord_id" | "discord_handle" | "name";

export interface BlacklistMatch<C extends BlacklistMatchCandidate> {
  entry: C;
  matchedBy: BlacklistMatchBy;
}

/** Pessoa normalizada, pronta para comparar. */
export interface NormalizedBlacklistActor {
  playerId: string | null;
  discordId: string | null;
  discordHandle: string | null;
  names: string[];
}

export function normalizeBlacklistActor(actor: BlacklistActor): NormalizedBlacklistActor {
  const orNull = (v: string) => (v === "" ? null : v);
  const names = new Set<string>();
  for (const name of actor.names ?? []) {
    if (!name) continue;
    const normalized = normalizeBlacklistName(name);
    if (normalized !== "") names.add(normalized);
  }
  return {
    playerId: actor.playerId ? orNull(normalizeBlacklistIdentifier("player_id", actor.playerId)) : null,
    discordId: actor.discordId ? orNull(normalizeBlacklistIdentifier("discord_id", actor.discordId)) : null,
    discordHandle: actor.discordHandle ? orNull(normalizeBlacklistIdentifier("discord_handle", actor.discordHandle)) : null,
    names: [...names],
  };
}

/**
 * Regra de COINCIDÊNCIA (BL4). Só entradas ATIVAS casam. Para cada entrada:
 * 1. id forte primeiro: `player_id` ou `discord_id` iguais aos da pessoa → casa, mesmo com nick trocado;
 * 2. senão, CONFLITO de id veta: a pessoa tem um id de um tipo e a entrada tem ids desse tipo, mas nenhum
 *    igual, então é outra pessoa (homônimo) e NÃO casa por @ nem por nome;
 * 3. sem conflito: casa pelo @ do Discord e, por último, por nome (`game_nick` / `common_nick`).
 */
export function matchBlacklistEntries<C extends BlacklistMatchCandidate>(actor: BlacklistActor, candidates: readonly C[]): BlacklistMatch<C>[] {
  const a = normalizeBlacklistActor(actor);
  const names = new Set(a.names);
  const out: BlacklistMatch<C>[] = [];
  for (const entry of candidates) {
    if (!entry.active) continue;
    const valuesOf = (kind: BlacklistIdentifierKind) => entry.aliases.filter((x) => x.kind === kind).map((x) => x.normalizedValue);
    const entryPlayerIds = valuesOf("player_id");
    const entryDiscordIds = valuesOf("discord_id");
    if (a.playerId && entryPlayerIds.includes(a.playerId)) {
      out.push({ entry, matchedBy: "player_id" });
      continue;
    }
    if (a.discordId && entryDiscordIds.includes(a.discordId)) {
      out.push({ entry, matchedBy: "discord_id" });
      continue;
    }
    const conflict = (a.playerId !== null && entryPlayerIds.length > 0) || (a.discordId !== null && entryDiscordIds.length > 0);
    if (conflict) continue;
    if (a.discordHandle && valuesOf("discord_handle").includes(a.discordHandle)) {
      out.push({ entry, matchedBy: "discord_handle" });
      continue;
    }
    if (entry.aliases.some((x) => BLACKLIST_NAME_KINDS.includes(x.kind) && names.has(x.normalizedValue))) {
      out.push({ entry, matchedBy: "name" });
    }
  }
  return out;
}

/** Forma da entrada na API e na tela. A nota interna só vai para quem pode ler a blacklist (ver o controller). */
export interface BlacklistIdentifierView {
  id: string;
  kind: BlacklistIdentifierKind;
  value: string;
  active: boolean;
}

export interface BlacklistPersonRef {
  id: string;
  name: string;
}

export interface BlacklistEntryView {
  id: string;
  displayName: string;
  publicText: string | null;
  /** `null` quando quem pede não pode ler a blacklist (nunca sai para esses). */
  internalNote: string | null;
  origin: BlacklistOrigin;
  active: boolean;
  linkedUser: BlacklistPersonRef | null;
  identifiers: BlacklistIdentifierView[];
  createdAt: string;
  createdBy: BlacklistPersonRef | null;
  updatedAt: string;
  removedAt: string | null;
  removedBy: BlacklistPersonRef | null;
}

/** O que o banimento fez com a blacklist (TASK-114.01, BL2): criou uma entrada, completou uma, ou não pôde. */
export type BanBlacklistAction = "created" | "completed" | "none";

export interface BanBlacklistView {
  action: BanBlacklistAction;
  entryId: string | null;
  displayName: string | null;
  /** Identificadores que ficaram de fora porque já estão em outra entrada, ou entradas que não foram juntadas. */
  leftOut: string[];
}

/**
 * Situação do mural no Discord (TASK-114.03), para a tela da staff. Sempre em português e sem erro cru do Discord:
 * - `off`: mural desligado, com o motivo (sem canal configurado ou bot desligado);
 * - `pending`: ligado, mas a primeira sincronização ainda não terminou;
 * - `ok`: última sincronização deu certo, com a hora e quantas pessoas estão no mural;
 * - `error`: a última passada falhou (motivo em frase), com a hora da última tentativa e da última que deu certo.
 */
export type BlacklistMuralStatusView =
  | { state: "off"; reason: string }
  | { state: "pending" }
  | { state: "ok"; syncedAt: string; count: number }
  | { state: "error"; reason: string; lastAttemptAt: string; lastOkAt: string | null };
