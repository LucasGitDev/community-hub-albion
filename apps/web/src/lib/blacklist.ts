import { blacklistIdentifierInputSchema, type BanBlacklistView, type BlacklistIdentifierKind, type BlacklistMuralStatusView } from "@albion-hub/shared";
import { formatDateTime } from "@/lib/format";
import type { BlacklistConflict } from "@/api/blacklist";

/**
 * Regras de tela da blacklist (TASK-114.02). Sem I/O: o que a staff lê e confirma sai daqui, e a API decide o resto.
 * Os limites e a normalização vêm do shared, o mesmo código que a API usa, para o erro aparecer antes do envio.
 */

/** Rótulo de cada tipo de identificador, como a staff fala. */
const IDENTIFIER_LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "Nick do jogo",
  common_nick: "Outro apelido",
  discord_id: "ID do Discord",
  discord_handle: "@ do Discord",
  player_id: "ID no Albion",
};

export function identifierLabel(kind: BlacklistIdentifierKind): string {
  return IDENTIFIER_LABEL[kind];
}

/** Mensagem de um identificador inválido, ou `null` quando ele passa. Mesma regra do schema da API. */
export function identifierError(kind: BlacklistIdentifierKind, value: string): string | null {
  const parsed = blacklistIdentifierInputSchema.safeParse({ kind, value });
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Identificador inválido.");
}

/** Estado do formulário de uma entrada. Textos em string: vazio vira nulo só na hora de enviar. */
export interface BlacklistDraft {
  displayName: string;
  publicText: string;
  internalNote: string;
  identifiers: { kind: BlacklistIdentifierKind; value: string }[];
}

/** Rascunho de uma entrada existente: só os textos. Os identificadores existentes ficam na própria edição. */
export function draftFromEntry(entry: { displayName: string; publicText: string | null; internalNote: string | null }): BlacklistDraft {
  return { displayName: entry.displayName, publicText: entry.publicText ?? "", internalNote: entry.internalNote ?? "", identifiers: [] };
}

/** Texto do mural antes e depois, para a confirmação de edição. Vazio e só espaço contam como nenhum. */
export type PublicTextChange =
  | { kind: "unchanged"; before: string | null; after: string | null }
  | { kind: "set"; before: null; after: string }
  | { kind: "changed"; before: string; after: string }
  | { kind: "cleared"; before: string; after: null };

export function publicTextChange(before: string | null, after: string | null): PublicTextChange {
  const b = before?.trim() ? before.trim() : null;
  const a = after?.trim() ? after.trim() : null;
  if (b === a) return { kind: "unchanged", before: b, after: a };
  if (b === null && a !== null) return { kind: "set", before: null, after: a };
  if (b !== null && a === null) return { kind: "cleared", before: b, after: null };
  return { kind: "changed", before: b ?? "", after: a ?? "" };
}

/**
 * Frases do que a edição muda, para a confirmação. A nota interna aparece só como "alterada": o valor não sai
 * do formulário na confirmação (a timeline também não leva a nota, T14).
 */
export function summarizeEdit(before: BlacklistDraft, after: BlacklistDraft, removedLabels: readonly string[]): string[] {
  const lines: string[] = [];
  if (before.displayName.trim() !== after.displayName.trim()) lines.push(`Nome: de "${before.displayName.trim()}" para "${after.displayName.trim()}"`);
  const mural = publicTextChange(before.publicText, after.publicText);
  if (mural.kind !== "unchanged") lines.push(`Mural: de "${mural.before ?? "nenhum"}" para "${mural.after ?? "nenhum"}"`);
  if (before.internalNote.trim() !== after.internalNote.trim()) lines.push("Nota interna: alterada");
  if (after.identifiers.length > 0) lines.push(`Identificadores incluídos: ${after.identifiers.map((i) => `${identifierLabel(i.kind)}: ${i.value}`).join("; ")}`);
  if (removedLabels.length > 0) lines.push(`Identificadores tirados: ${removedLabels.join("; ")}`);
  return lines;
}

/** Forma mínima do membro que o painel já conhece (o `AdminMember` cabe aqui). */
export interface MemberPrefillSource {
  id: string;
  discordId: string;
  discordUsername: string;
  displayName: string | null;
  gameNick: string | null;
  albion: { playerId: string | null };
}

/**
 * Rascunho a partir de um membro: nick, @ e ids que o painel já tem. O nome da entrada é o nick do jogo, depois o
 * nome do painel, depois o @. O apelido só entra quando há nick do jogo e o nome do painel é diferente dele.
 */
export function prefillFromMember(member: MemberPrefillSource): BlacklistDraft {
  const identifiers: BlacklistDraft["identifiers"] = [];
  if (member.gameNick) identifiers.push({ kind: "game_nick", value: member.gameNick });
  if (member.gameNick && member.displayName && member.displayName !== member.gameNick) identifiers.push({ kind: "common_nick", value: member.displayName });
  identifiers.push({ kind: "discord_id", value: member.discordId });
  identifiers.push({ kind: "discord_handle", value: member.discordUsername });
  if (member.albion.playerId) identifiers.push({ kind: "player_id", value: member.albion.playerId });
  return { displayName: member.gameNick || member.displayName || member.discordUsername, publicText: "", internalNote: "", identifiers };
}

/** Contador de caracteres: perto do limite (90%) muda de tom, e estourado diz que passou. */
export function counterState(length: number, max: number): { text: string; state: "normal" | "near" | "over" } {
  const state = length > max ? "over" : length >= max * 0.9 ? "near" : "normal";
  return { text: `${length} de ${max}`, state };
}

export type BlacklistStatusFilter = "active" | "removed" | "all";

/**
 * Chave da lista: a busca e o filtro. Trocar a chave cancela a carga anterior (`usePagedList`), então a resposta
 * de uma busca velha nunca sobrescreve a nova.
 */
export function listKey({ q, status }: { q: string; status: BlacklistStatusFilter }): string {
  const params = new URLSearchParams();
  const term = q.trim();
  if (term) params.set("q", term);
  params.set("status", status);
  return params.toString();
}

/** Mensagem do 409 de cadastro: o primeiro identificador que já está em outra entrada, com o nome dela. */
export function conflictMessage(conflicts: readonly BlacklistConflict[]): string {
  const first = conflicts[0];
  if (!first) return "Este identificador já está na blacklist.";
  return `${identifierLabel(first.kind)} ${first.value} já está na blacklist, na entrada "${first.entry.displayName}".`;
}

/** O que o banimento fez com a blacklist, em frase para o diálogo. Tom `warning` quando nada entrou. */
export function banBlacklistCopy(view: BanBlacklistView): { tone: "success" | "warning"; title: string; body: string } {
  const name = view.displayName ?? "A pessoa";
  if (view.action === "created") return { tone: "success", title: `${name} entrou na blacklist.`, body: "A entrada foi criada com os identificadores conhecidos da pessoa." };
  if (view.action === "completed") return { tone: "success", title: `A entrada de ${name} foi completada.`, body: "Os identificadores que faltavam entraram na entrada que já existia." };
  return {
    tone: "warning",
    title: "A pessoa não entrou na blacklist.",
    body: "Não havia nenhum identificador livre para cadastrar: todos já estão em outra entrada, ou a pessoa não tinha nenhum.",
  };
}

/**
 * Valor digitado no campo de identificador e ainda não incluído. Gravar com esse valor pendente tem de incluí-lo
 * antes (ou recusar com erro no campo): devolve o PRÓXIMO rascunho, sem mutar o atual, para quem chama validar,
 * revisar e gravar com o mesmo dado.
 */
export function withPendingIdentifier(
  draft: BlacklistDraft,
  kind: BlacklistIdentifierKind,
  value: string,
): { ok: true; draft: BlacklistDraft } | { ok: false; error: string } {
  if (value.trim() === "") return { ok: true, draft };
  const error = identifierError(kind, value);
  if (error) return { ok: false, error };
  const clean = value.trim();
  if (draft.identifiers.some((i) => i.kind === kind && i.value.trim().toLowerCase() === clean.toLowerCase())) {
    return { ok: false, error: "Esse identificador já está na lista deste formulário." };
  }
  return { ok: true, draft: { ...draft, identifiers: [...draft.identifiers, { kind, value: clean }] } };
}

/**
 * Frases que dependem da situação do mural (TASK-114.03). Num lugar só: a linha da tela e os três diálogos leem daqui.
 * Com a situação ainda não carregada (`null`), nenhuma frase afirma que o mural está ligado ou desligado.
 */
export type MuralTone = "neutral" | "success" | "danger";

/** Linha discreta da tela com a situação do mural. */
export function muralLine(status: BlacklistMuralStatusView | null): { tone: MuralTone; text: string } {
  if (!status) return { tone: "neutral", text: "Situação do mural indisponível agora." };
  if (status.state === "off") return { tone: "neutral", text: `Mural desligado. ${status.reason}` };
  if (status.state === "pending") return { tone: "neutral", text: "Mural: a primeira sincronização ainda não terminou." };
  if (status.state === "ok") {
    return { tone: "success", text: `Mural ligado: ${status.count} ${status.count === 1 ? "pessoa" : "pessoas"} no canal, sincronizado às ${formatDateTime(status.syncedAt)}.` };
  }
  const lastOk = status.lastOkAt ? `; última sincronização que deu certo às ${formatDateTime(status.lastOkAt)}` : "; nenhuma sincronização deu certo ainda";
  return { tone: "danger", text: `Mural com erro. ${status.reason} Última tentativa às ${formatDateTime(status.lastAttemptAt)}${lastOk}.` };
}

/** Texto abaixo do campo "Texto do mural" e nos resumos de banimento e edição. */
export function muralTextHint(status: BlacklistMuralStatusView | null): string {
  if (!status) return "Outras pessoas veem este texto no mural do Discord quando ele estiver ligado.";
  if (status.state === "off") return "O mural está desligado: este texto não aparece no Discord até ele ser ligado.";
  if (status.state === "ok") return "Outras pessoas veem este texto no mural do Discord. Quem vê o canal também vê o nome e os nicks do jogo, mesmo sem texto.";
  return "Outras pessoas veem este texto no mural do Discord quando o mural estiver funcionando.";
}

/** Linha "O que sai com ela" do diálogo de tirar, quando a entrada tem texto do mural. */
export function muralRemoveHint(status: BlacklistMuralStatusView | null): string {
  if (!status) return "O texto do mural. Sai do canal quando o mural sincronizar.";
  if (status.state === "off") return "O texto do mural. O mural está desligado, então nada foi publicado.";
  if (status.state === "ok") return "O texto do mural. A mensagem da pessoa sai do canal logo depois de tirar.";
  return "O texto do mural. Sai do canal quando o mural sincronizar.";
}

