import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "@/api/http";

/** Uma página de qualquer lista com cursor. `nextCursor` null quando acabou. */
export interface PagedPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Resposta da carga atual, marcada com a chave da query que a pediu: resposta de filtro antigo nunca entra na tela. */
export interface PagedState<T> {
  key: string;
  items: T[];
  nextCursor: string | null;
  error: string | null;
  moreError: string | null;
}

export interface PagedListOptions<T> {
  /** Query da lista (filtros). Cada chave nova cancela a carga anterior e zera a tela. */
  key: string;
  /** Sem `enabled`, a lista não busca nada (filtro que não se aplica a ela). */
  enabled?: boolean;
  /**
   * Busca uma página da query `key`. Precisa ser uma função estável (de módulo): a carga roda de novo quando ela muda.
   */
  fetchPage: (key: string, options: { cursor?: string | null; signal: AbortSignal }) => Promise<PagedPage<T>>;
  /** Mensagens de erro da primeira página e da página seguinte, em português. */
  loadError: string;
  moreError: string;
}

/**
 * Lista paginada por cursor, presa à chave da query (TASK-099 e TASK-103). A primeira página vem da chave; "Carregar
 * mais" acumula a próxima sem repetir o que já está na tela; trocar a chave cancela o que estava indo e a tela
 * mostra o esqueleto até a resposta da chave nova. Resposta de chave antiga é descartada.
 */
export function usePagedList<T>({ key, enabled = true, fetchPage, loadError, moreError }: PagedListOptions<T>) {
  const [load, setLoad] = useState<PagedState<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const moreRef = useRef<AbortController | null>(null);

  // Carga da primeira página. Cada chave ou nova tentativa cancela a anterior; a resposta só vale para a chave dela.
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetchPage(key, { signal: controller.signal })
      .then((page) => setLoad({ key, items: page.items, nextCursor: page.nextCursor, error: null, moreError: null }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({ key, items: [], nextCursor: null, error: errorText(e, loadError), moreError: null });
      });
    return () => {
      controller.abort();
      moreRef.current?.abort();
    };
  }, [key, enabled, attempt, fetchPage, loadError]);

  const current = enabled && load?.key === key ? load : null;

  const loadMore = useCallback(async () => {
    const cursor = load?.key === key ? load.nextCursor : null;
    if (!cursor || loadingMore) return;
    const target = key;
    const controller = new AbortController();
    moreRef.current = controller;
    setLoadingMore(true);
    try {
      const page = await fetchPage(target, { cursor, signal: controller.signal });
      // Só o cursor avança; o que já está na tela fica (paginação é acúmulo, não troca).
      setLoad((prev) => (prev && prev.key === target ? { ...prev, items: [...prev.items, ...page.items], nextCursor: page.nextCursor, moreError: null } : prev));
    } catch (e) {
      if (!controller.signal.aborted) {
        setLoad((prev) => (prev && prev.key === target ? { ...prev, moreError: errorText(e, moreError) } : prev));
      }
    } finally {
      setLoadingMore(false);
    }
  }, [key, load, loadingMore, fetchPage, moreError]);

  const retry = useCallback(() => {
    setLoad(null);
    setAttempt((n) => n + 1);
  }, []);

  return { current, loadingMore, loadMore: () => void loadMore(), retry };
}
