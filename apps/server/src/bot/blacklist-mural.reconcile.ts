import type { EntryRow } from "@albion-hub/db";
import { buildMuralContent, muralContentHash, muralMark, readMuralMark, type MuralEntryInput } from "../domain/blacklist-mural.js";
import { MURAL_PAGE_SIZE, type MuralChannelGateway, type MuralMessage, type MuralPost } from "./blacklist-mural.gateway.js";

/**
 * Reconciliação do mural (TASK-114.03). Compara o que o banco diz que deve estar no canal com o que o canal tem,
 * e corrige a diferença. Sem estado guardado: cada passada lê o canal inteiro, então reiniciar, queda no meio ou
 * mensagem apagada à mão se resolvem na passada seguinte, sem duplicar.
 *
 * Regras:
 * - só é do mural a mensagem cujo autor é o próprio bot E cujo rodapé tem a marca; o resto nunca é tocado;
 * - leitura incompleta (qualquer página falhou, ou passou de 2000 mensagens) não publica nem apaga nada;
 * - sem permissão ou canal inexistente interrompe a passada com o motivo; falha numa mensagem não para as outras;
 * - Unknown Message (10008) ao editar ou apagar não é erro: a próxima passada resolve;
 * - mais de uma mensagem da mesma entrada: fica a mais antiga (menor id), as outras saem.
 */

/** Teto de mensagens lidas numa passada. Acima disso o canal não é mais de mural e a passada para sem escrever. */
export const MURAL_MAX_MESSAGES = 2000;

export const REASON_NOT_CONNECTED = "O bot ainda não está conectado ao Discord. A sincronização roda quando ele ficar pronto.";
export const REASON_NO_ACCESS = "O bot não tem acesso ao canal do mural. Confira se ele está no servidor e se vê o canal.";
export const REASON_NO_PERMISSION =
  "O Discord recusou: o bot não tem permissão no canal do mural. Libere para o cargo do bot Ver canal, Enviar mensagens, Inserir links e Ver histórico de mensagens.";
export const REASON_CHANNEL = "O canal do mural não foi encontrado ou não é de texto. Confira o canal configurado no servidor.";
export const REASON_TOO_MANY = `O canal do mural tem mais de ${MURAL_MAX_MESSAGES} mensagens. Apague as que não são do mural para a sincronização voltar.`;
export const REASON_READ = "Não consegui ler o canal do mural. Nova tentativa na próxima passada.";
export const REASON_WRITE = "Não consegui atualizar parte do mural no Discord. Nova tentativa na próxima passada.";
export const REASON_DB = "Não consegui ler a blacklist para o mural. Nova tentativa na próxima passada.";

/** Erro que interrompe a passada, com a frase que a tela mostra. */
export class MuralPassError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "MuralPassError";
  }
}

/** O que deve estar no canal para uma entrada ativa. */
export interface MuralDesired {
  entryId: string;
  hash: string;
  post: MuralPost;
}

export interface ReconcileOutcome {
  /** Escritas que falharam (sem ser fatais). A passada seguiu e a próxima tenta de novo. */
  failed: number;
  /** Mensagens publicadas, editadas ou apagadas com sucesso. */
  writes: number;
}

/** Entrada ativa do banco para o mural: só identificadores ativos, e só os que o mural mostra. */
export function toMuralDesired(entry: EntryRow): MuralDesired {
  const input: MuralEntryInput = {
    id: entry.id,
    displayName: entry.displayName,
    publicText: entry.publicText,
    identifiers: entry.identifiers.filter((i) => i.active).map((i) => ({ kind: i.kind, value: i.value })),
    createdAt: entry.createdAt,
  };
  const content = buildMuralContent(input);
  const hash = muralContentHash(content);
  return { entryId: entry.id, hash, post: { content, footer: muralMark(entry.id, hash) } };
}

/** Códigos do Discord (ou da porta) que param a passada inteira, cada um com a frase para a tela. */
const FATAL_CODES = new Map<unknown, string>([
  [50001, REASON_NO_ACCESS],
  [50013, REASON_NO_PERMISSION],
  [10003, REASON_CHANNEL],
  ["BLACKLIST_MURAL_CHANNEL_INVALID", REASON_CHANNEL],
]);

/** Código de erro do Discord (ou da porta), quando existe. */
export function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
}

/** Frase da tela para um erro de leitura ou escrita que para a passada. `fallback` cobre o resto. */
function reasonFor(error: unknown, fallback: string): string {
  return FATAL_CODES.get(codeOf(error)) ?? fallback;
}

interface OwnMessage {
  messageId: string;
  entryId: string;
  hash: string;
}

/** Lê o canal inteiro e devolve só as mensagens que são do mural, da mais antiga para a mais nova. */
async function readOwnMessages(gateway: MuralChannelGateway, botId: string): Promise<OwnMessage[]> {
  const own: OwnMessage[] = [];
  let total = 0;
  let before: string | null = null;
  for (;;) {
    let page: MuralMessage[];
    try {
      page = await gateway.readPage(before);
    } catch (error) {
      throw new MuralPassError(reasonFor(error, REASON_READ));
    }
    total += page.length;
    if (total > MURAL_MAX_MESSAGES) throw new MuralPassError(REASON_TOO_MANY);
    for (const message of page) {
      if (message.authorId !== botId) continue;
      const mark = readMuralMark(message.footer);
      if (mark) own.push({ messageId: message.id, entryId: mark.entryId, hash: mark.hash });
    }
    if (page.length < MURAL_PAGE_SIZE) break;
    before = page[page.length - 1]!.id;
  }
  return own.sort((a, b) => (BigInt(a.messageId) < BigInt(b.messageId) ? -1 : BigInt(a.messageId) > BigInt(b.messageId) ? 1 : 0));
}

/** Resultado de uma escrita: `gone` quando a mensagem já não existe (a próxima passada publica de novo). */
type WriteResult = "ok" | "gone" | "failed";

/** Uma escrita. Erro fatal para a passada; 10008 vira `gone`; o resto conta como falha e segue. */
async function write(op: () => Promise<unknown>): Promise<WriteResult> {
  try {
    await op();
    return "ok";
  } catch (error) {
    if (codeOf(error) === 10008) return "gone";
    if (FATAL_CODES.has(codeOf(error))) throw new MuralPassError(reasonFor(error, REASON_WRITE));
    return "failed";
  }
}

/**
 * Uma passada completa. Lança `MuralPassError` quando a leitura é incompleta ou quando um erro fatal para a
 * passada; isso não escreve nada que não tenha sido decidido antes. Devolve a contagem para o serviço.
 */
export async function reconcileMural(gateway: MuralChannelGateway, desired: readonly MuralDesired[]): Promise<ReconcileOutcome> {
  const botId = gateway.botUserId();
  if (!botId) throw new MuralPassError(REASON_NOT_CONNECTED);
  const own = await readOwnMessages(gateway, botId);

  const byEntry = new Map<string, OwnMessage[]>();
  for (const message of own) byEntry.set(message.entryId, [...(byEntry.get(message.entryId) ?? []), message]);
  const wanted = new Set(desired.map((d) => d.entryId));

  let failed = 0;
  let writes = 0;
  const count = (result: WriteResult) => {
    if (result === "ok") writes++;
    if (result === "failed") failed++;
  };

  // Publicar o que falta e editar o que mudou. A mais antiga de cada entrada é a que fica.
  for (const target of desired) {
    const [keep] = byEntry.get(target.entryId) ?? [];
    if (!keep) {
      count(await write(() => gateway.post(target.post)));
    } else if (keep.hash !== target.hash) {
      const result = await write(() => gateway.edit(keep.messageId, target.post));
      count(result);
    }
  }

  // Apagar duplicatas (todas exceto a mais antiga) e mensagens de entradas que não estão mais ativas.
  for (const [entryId, messages] of byEntry) {
    const doomed = wanted.has(entryId) ? messages.slice(1) : messages;
    for (const message of doomed) {
      count(await write(() => gateway.remove(message.messageId)));
    }
  }

  return { failed, writes };
}
