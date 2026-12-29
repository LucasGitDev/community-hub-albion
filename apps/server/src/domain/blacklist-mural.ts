import { createHash } from "node:crypto";
import { UUID_PATTERN, type BlacklistIdentifierKind } from "@albion-hub/shared";

/**
 * Mural da blacklist no Discord (TASK-114.03, BL6/BL7). Funções PURAS: conteúdo do embed, escape, cortes, a marca
 * que o bot grava no rodapé para se reconhecer e o hash do conteúdo. Sem I/O e sem discord.js.
 *
 * O que o mural mostra: nome, texto do mural (se houver), identificadores DO JOGO e a data em que entrou.
 * O que nunca mostra: nota interna, id do Discord, @ do Discord e quem cadastrou. A entrada que chega aqui não tem
 * esses campos, e os identificadores do Discord são descartados em `buildMuralContent`. Os testes travam isso.
 */

/** Limites do Discord para embed. Medidos em pontos de código, como o Discord conta. */
export const MURAL_LIMITS = { title: 256, description: 4096, fieldName: 256, fieldValue: 1024, footer: 2048 } as const;

/** Cor do embed: vermelho discreto, o mesmo tom de alerta do painel. */
export const MURAL_COLOR = 0xc0392b;

const ELLIPSIS = "…";
/** Zero-width space: quebra menção (`@`) e link automático (`://`) sem mudar o texto que a pessoa lê. */
const ZWSP = "\u200B";

/** Identificadores que vão ao mural: só os do jogo, na ordem em que aparecem. O Discord fica de fora de propósito. */
const MURAL_KINDS: readonly BlacklistIdentifierKind[] = ["game_nick", "common_nick", "player_id"];
const KIND_LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "Nick do jogo",
  common_nick: "Apelido",
  player_id: "ID no Albion",
  discord_id: "ID do Discord",
  discord_handle: "@ do Discord",
};

export interface MuralIdentifier {
  kind: BlacklistIdentifierKind;
  value: string;
}

/** Entrada como o mural a vê: só o que pode ir ao canal. Quem chama já escolheu as entradas ativas. */
export interface MuralEntryInput {
  id: string;
  displayName: string;
  publicText: string | null;
  identifiers: readonly MuralIdentifier[];
  createdAt: Date;
}

export interface MuralField {
  name: string;
  value: string;
}

/** Conteúdo do embed já escapado e cortado: o que vai ao Discord, e o que entra no hash. */
export interface MuralContent {
  title: string;
  description?: string;
  fields: MuralField[];
}

/** Escapa markdown, menção e link em texto digitado. Não corta: quem corta é `fitMural`. */
export function escapeMural(raw: string): string {
  return raw
    .replace(/[\\*_~`|>#\-[\]()<]/g, (c) => `\\${c}`)
    .replace(/@/g, `@${ZWSP}`)
    .replace(/:\/\//g, `:${ZWSP}//`);
}

/** Quantidade de pontos de código, que é como o Discord mede o limite. */
function codePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * Escapa e corta para caber em `limit` pontos de código. O corte é feito no texto ORIGINAL, antes de escapar, então
 * nunca sobra uma barra de escape ou um zero-width pela metade. Quando corta, termina com reticências.
 */
export function fitMural(raw: string, limit: number): string {
  const full = escapeMural(raw);
  if (codePoints(full) <= limit) return full;
  const chars = Array.from(raw);
  // Maior prefixo cujo escape, mais as reticências, cabe no limite. O tamanho do escape cresce com o prefixo.
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (codePoints(escapeMural(chars.slice(0, mid).join(""))) + 1 <= limit) low = mid;
    else high = mid - 1;
  }
  return `${escapeMural(chars.slice(0, low).join(""))}${ELLIPSIS}`;
}

/** Nome e rótulos vêm numa linha só: espaços e quebras viram um espaço antes de escapar. */
function oneLine(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** Data de entrada no fuso da guilda (América/São Paulo), dd/mm/aaaa. */
const DAY = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });

/** Título de quem não tem nada do jogo para mostrar. */
const NO_GAME_NAME = "Pessoa sem nick do jogo";

/**
 * Nome que pode ir ao mural. O banimento de quem não tem nick do jogo grava o @ ou o id do Discord como nome da entrada,
 * e nenhum dos dois pode aparecer no canal: nesse caso entra o primeiro identificador do jogo, ou uma frase neutra.
 */
function muralName(entry: MuralEntryInput, game: readonly MuralIdentifier[]): string {
  const name = oneLine(entry.displayName);
  const bare = (value: string) => value.trim().replace(/^@+/, "").toLowerCase();
  const fromDiscord =
    name.startsWith("@") ||
    /^\d{17,20}$/.test(name) ||
    entry.identifiers.some((i) => (i.kind === "discord_id" || i.kind === "discord_handle") && bare(i.value) === bare(name));
  return fromDiscord ? oneLine(game[0]?.value ?? NO_GAME_NAME) : name;
}

/** Conteúdo do embed de uma entrada. Função pura: mesma entrada, mesmo conteúdo, mesmo hash. */
export function buildMuralContent(entry: MuralEntryInput): MuralContent {
  const game = MURAL_KINDS.flatMap((kind) => entry.identifiers.filter((i) => i.kind === kind).map((i) => ({ kind, value: i.value })));
  const title = fitMural(muralName(entry, game), MURAL_LIMITS.title);
  const text = entry.publicText?.trim() ? entry.publicText.trim() : null;
  const description = text ? fitMural(text, MURAL_LIMITS.description) : undefined;

  const fields: MuralField[] = [];
  if (game.length > 0) {
    const lines = game.map((i) => `${KIND_LABEL[i.kind]}: ${oneLine(i.value)}`).join("\n");
    fields.push({ name: "Identificadores do jogo", value: fitMural(lines, MURAL_LIMITS.fieldValue) });
  }
  fields.push({ name: "Na blacklist desde", value: DAY.format(entry.createdAt) });
  return { title, ...(description !== undefined ? { description } : {}), fields };
}

/**
 * Hash curto do conteúdo (8 hex). Muda quando o que aparece no mural muda; não depende do relógio nem do rodapé.
 */
export function muralContentHash(content: MuralContent): string {
  return createHash("sha256").update(JSON.stringify([content.title, content.description ?? null, content.fields])).digest("hex").slice(0, 8);
}

const MARK_HEAD = "Mural da blacklist · ";
const MARK_PATTERN = /^Mural da blacklist · ([A-Za-z0-9_-]{22}):([0-9a-f]{8})$/;

/** Id da entrada (UUID) em 22 caracteres base64url: a marca fica curta no rodapé. */
export function entryIdToToken(entryId: string): string {
  if (!UUID_PATTERN.test(entryId)) throw new Error("Id de entrada inválido para a marca do mural");
  return Buffer.from(entryId.replace(/-/g, ""), "hex").toString("base64url");
}

/** Volta do token para o UUID. `null` se o token não é o de um UUID canônico. */
export function tokenToEntryId(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const buffer = Buffer.from(token, "base64url");
  if (buffer.length !== 16 || buffer.toString("base64url") !== token) return null;
  const hex = buffer.toString("hex");
  const entryId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return UUID_PATTERN.test(entryId) ? entryId : null;
}

/** Marca gravada no rodapé do embed: entrada e hash do conteúdo publicado. */
export function muralMark(entryId: string, hash: string): string {
  return `${MARK_HEAD}${entryIdToToken(entryId)}:${hash}`;
}

/**
 * Lê a marca do rodapé. Marca que não bate com o formato é `null`: não é mensagem do mural, e o serviço nunca a toca.
 */
export function readMuralMark(footer: string | null | undefined): { entryId: string; hash: string } | null {
  if (!footer) return null;
  const match = MARK_PATTERN.exec(footer);
  if (!match) return null;
  const entryId = tokenToEntryId(match[1]!);
  return entryId ? { entryId, hash: match[2]! } : null;
}

