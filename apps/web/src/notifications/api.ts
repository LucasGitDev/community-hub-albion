import type { MyNotificationsDto } from "@albion-hub/shared";
import { useCallback, useEffect, useState } from "react";

const MESSAGE_FALLBACK = "Não foi possível salvar agora. Tente de novo em instantes.";

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" ? body.message : MESSAGE_FALLBACK;
}

const LOAD_FALLBACK = "Não foi possível carregar agora. Tente de novo em instantes.";

async function fetchPreference(signal?: AbortSignal): Promise<MyNotificationsDto> {
  let res: Response;
  try {
    res = await fetch("/api/me/notifications", { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(LOAD_FALLBACK, { cause: error });
  }
  if (!res.ok) throw new Error(res.status >= 500 ? LOAD_FALLBACK : await readError(res));
  return (await res.json()) as MyNotificationsDto;
}

/** Grava a preferência. Erro vem com a mensagem PT-BR da API; quem chama desfaz a troca na tela. */
export async function saveDmNoticesPreference(dmNoticesEnabled: boolean): Promise<MyNotificationsDto> {
  let res: Response;
  try {
    res = await fetch("/api/me/notifications", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ dmNoticesEnabled }),
    });
  } catch {
    throw new Error(MESSAGE_FALLBACK);
  }
  if (!res.ok) throw new Error(res.status >= 500 ? MESSAGE_FALLBACK : await readError(res));
  return (await res.json()) as MyNotificationsDto;
}

export type DmNoticesState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; enabled: boolean; saving: boolean; saveError: string | null };

/**
 * Preferência de avisos no privado (TASK-109). Troca na hora: a tela já mostra o novo valor e, se o servidor recusar,
 * volta ao que estava com a mensagem. Não há botão de salvar.
 */
export function useDmNotices() {
  const [state, setState] = useState<DmNoticesState>({ status: "loading" });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchPreference(controller.signal)
      .then((data) => setState({ status: "ready", enabled: data.dmNoticesEnabled, saving: false, saveError: null }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : LOAD_FALLBACK });
      });
    return () => controller.abort();
  }, [version]);

  const reload = useCallback(() => {
    setState({ status: "loading" });
    setVersion((v) => v + 1);
  }, []);

  /** `previous` é o valor que a tela mostra agora. Com a chave travada enquanto salva, não há corrida de cliques. */
  const toggle = useCallback(async (previous: boolean, saving: boolean) => {
    if (saving) return;
    const next = !previous;
    setState((s) => (s.status === "ready" ? { ...s, enabled: next, saving: true, saveError: null } : s));
    try {
      const saved = await saveDmNoticesPreference(next);
      setState((s) => (s.status === "ready" ? { ...s, enabled: saved.dmNoticesEnabled, saving: false, saveError: null } : s));
    } catch (error) {
      const message = error instanceof Error ? error.message : MESSAGE_FALLBACK;
      setState((s) => (s.status === "ready" ? { ...s, enabled: previous, saving: false, saveError: message } : s));
    }
  }, []);

  return { state, reload, toggle };
}
