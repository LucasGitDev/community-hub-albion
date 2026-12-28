import type { LootSplitBoardPageDto, PendingSettlementsDto } from "@albion-hub/shared";
import { api } from "./http";

/**
 * Página de levas (TASK-103) contra as rotas da TASK-103 parte 1. Leitura apenas: nada daqui escreve no ledger.
 * A query chega só com os filtros (`eventId`, `userId`, `from`, `to`, `situation`); paginação e tamanho entram aqui.
 */

export const LOOT_SPLIT_PAGE_SIZE = 50;

/** Levas confirmadas, da mais nova para a mais antiga, com cursor. */
export function fetchLootSplitPage(query: URLSearchParams, options: { cursor?: string | null; signal?: AbortSignal } = {}): Promise<LootSplitBoardPageDto> {
  const params = new URLSearchParams(query);
  params.set("limit", String(LOOT_SPLIT_PAGE_SIZE));
  if (options.cursor) params.set("cursor", options.cursor);
  return api<LootSplitBoardPageDto>(`/api/loot-splits?${params.toString()}`, { signal: options.signal });
}

/** Fila "a fechar": evento finalizado sem leva viva confirmada, ou com rascunho. Não tem paginação. */
export function fetchPendingSettlements(query: URLSearchParams, options: { signal?: AbortSignal } = {}): Promise<PendingSettlementsDto> {
  const suffix = query.toString();
  return api<PendingSettlementsDto>(`/api/loot-splits/pending${suffix ? `?${suffix}` : ""}`, { signal: options.signal });
}
