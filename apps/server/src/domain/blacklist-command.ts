import type { BlacklistEntryView, BlacklistIdentifierKind } from "@albion-hub/shared";
import { fitMural } from "./blacklist-mural.js";

/**
 * Textos e formatação do `/blacklist` (TASK-114.04, BL8). Funções puras: sem discord.js e sem banco. O comando chama o
 * `BlacklistService` do painel e devolve estas frases; nenhuma regra nova mora aqui.
 */

export const BLACKLIST_COMMAND = {
  name: "blacklist",
  description: "Gerencia a blacklist de pessoas (só staff e admin)",
  add: { name: "adicionar", description: "Adiciona uma pessoa à blacklist" },
  check: { name: "consultar", description: "Mostra as entradas da blacklist de um nick ou @" },
  remove: { name: "tirar", description: "Tira uma entrada da blacklist" },
  options: {
    nick: { name: "nick", description: "Nick do jogo" },
    member: { name: "membro", description: "@ do Discord" },
    publicText: { name: "mural", description: "Texto que aparece no mural do canal (opcional)" },
    internalNote: { name: "nota", description: "Nota interna, só para a staff (opcional)" },
    entry: { name: "entrada", description: "Entrada da blacklist (escolha na lista)" },
  },
} as const;

export const BLACKLIST_REPLIES = {
  wrongGuild: "Esse comando só funciona no servidor da guilda.",
  notStaff: "Só staff e admin usam o /blacklist.",
  failed: "Não consegui concluir agora. Tente de novo em instantes.",
  needTarget: "Informe o nick ou o @ da pessoa.",
  notFound: "Entrada não encontrada. Escolha uma das sugestões do campo.",
  alreadyRemoved: "Essa entrada já foi tirada da blacklist.",
  protectedTarget: "Só um admin tira a entrada de alguém da staff ou de outro admin.",
  stillBanned: "Essa pessoa ainda está banida. Desbana antes de tirar a entrada da blacklist.",
  noActiveEntries: (query: string) => `Nenhuma entrada ativa na blacklist para "${query}".`,
  added: (name: string) => `Adicionada à blacklist: ${name}.`,
  removed: (name: string) => `Tirada da blacklist: ${name}.`,
  conflict: (kind: BlacklistIdentifierKind, value: string, entryName: string) =>
    `Este identificador já está na blacklist: ${IDENTIFIER_LABEL[kind]} "${value}", na entrada "${entryName}".`,
} as const;

/** Rótulos em português, como no aviso e no painel. */
export const IDENTIFIER_LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "nick do jogo",
  common_nick: "apelido",
  discord_id: "id do Discord",
  discord_handle: "@ do Discord",
  player_id: "id no Albion",
};

/** Limite de uma resposta do Discord, com folga para a mensagem não ser recusada. */
const REPLY_LIMIT = 1900;

/** Tetos por campo: somados cabem no limite da resposta, então a primeira entrada sempre aparece, mesmo com nota longa. */
const NAME_MAX = 150;
const IDENTIFIERS_MAX = 500;
const MURAL_MAX = 400;
const NOTE_MAX = 700;

/**
 * Resposta da consulta. Efêmera e só para quem gerencia, então a nota interna aparece (BL7). Corta se passar do limite
 * do Discord, dizendo quantas entradas ficaram de fora.
 */
export function formatConsultaReply(entries: readonly BlacklistEntryView[]): string {
  const blocks = entries.map((entry) => {
    const identifiers = entry.identifiers
      .filter((i) => i.active)
      .map((i) => `${IDENTIFIER_LABEL[i.kind]}: ${i.value}`)
      .join("; ");
    return [
      `**${fitMural(entry.displayName, NAME_MAX)}**`,
      `Identificadores: ${identifiers ? fitMural(identifiers, IDENTIFIERS_MAX) : "nenhum"}`,
      `Mural: ${entry.publicText ? fitMural(entry.publicText, MURAL_MAX) : "nenhum"}`,
      `Nota interna: ${entry.internalNote ? fitMural(entry.internalNote, NOTE_MAX) : "nenhuma"}`,
    ].join("\n");
  });
  const kept: string[] = [];
  let size = 0;
  for (const block of blocks) {
    const next = size + block.length + (kept.length > 0 ? 2 : 0);
    if (kept.length > 0 && next > REPLY_LIMIT) break;
    kept.push(block);
    size = next;
  }
  const hidden = blocks.length - kept.length;
  return [kept.join("\n\n"), hidden > 0 ? `E mais ${hidden} entrada(s) que não couberam nesta resposta.` : null].filter((part): part is string => !!part).join("\n\n");
}

/** Rótulo curto de uma entrada para as sugestões do autocomplete (Discord aceita até 100 caracteres). */
export function autocompleteName(entry: Pick<BlacklistEntryView, "displayName">): string {
  const name = entry.displayName.trim();
  return Array.from(name).length > 100 ? `${Array.from(name).slice(0, 99).join("")}…` : name;
}
