import type { NickRequestStatus, NickSyncFailurePerson, NickSyncRetryResult } from "@albion-hub/shared";
import { useCallback, useEffect, useState } from "react";

export interface MyNick {
  gameNick: string | null;
  /** Falta dizer quem indicou para registrar o nick (TASK-123): o formulário mostra o campo só então. */
  referralRequired: boolean;
  pending: { id: string; nick: string; status: NickRequestStatus; createdAt: string; updatedAt: string } | null;
  lastRejection: { nick: string; note: string | null; decidedAt: string } | null;
}

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" ? body.message : "Não foi possível enviar agora. Tente de novo em instantes.";
}

async function fetchMyNick(signal?: AbortSignal): Promise<MyNick> {
  const res = await fetch("/api/me/nick", { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as MyNick;
}

/** Erro do envio do nick. `field` diz qual campo a mensagem é de, para aparecer embaixo dele. */
export class NickSubmitError extends Error {
  constructor(
    message: string,
    readonly field?: "referrerNick",
  ) {
    super(message);
  }
}

/** Cria a solicitação ou corrige a pendente. `referrerNick` vai só quando o formulário pede (TASK-123). Erro vem com a mensagem PT-BR da API. */
export async function submitNick(nick: string, referrerNick?: string): Promise<MyNick> {
  const res = await fetch("/api/me/nick", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(referrerNick === undefined ? { nick } : { nick, referrerNick }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown; field?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message : "Não foi possível enviar agora. Tente de novo em instantes.";
    throw new NickSubmitError(message, body?.field === "referrerNick" ? "referrerNick" : undefined);
  }
  return (await res.json()) as MyNick;
}

export type MyNickState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: MyNick };

export function useMyNick() {
  const [state, setState] = useState<MyNickState>({ status: "loading" });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetchMyNick(controller.signal)
      .then((data) => setState({ status: "ready", data }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : "Erro ao carregar nick" });
      });
    return () => controller.abort();
  }, [version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const set = useCallback((data: MyNick) => setState({ status: "ready", data }), []);
  return { state, reload, set };
}

/** Não aplicado no Discord (TASK-106): o que falta para cada pessoa. Só a staff chega aqui (a API recusa os outros). */
export async function listNickSyncFailures(signal?: AbortSignal): Promise<NickSyncFailurePerson[]> {
  const res = await fetch("/api/staff/nick-sync-failures", { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { people: NickSyncFailurePerson[] }).people;
}

/** Tenta de novo apelido e cargo da pessoa. `person` é o que sobrou (`null` = nada mais a aplicar); `results` diz o que houve por ação. */
export async function retryNickSync(userId: string): Promise<{ person: NickSyncFailurePerson | null; results: NickSyncRetryResult[] }> {
  const res = await fetch(`/api/staff/nick-sync-failures/${userId}/retry`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { person: NickSyncFailurePerson | null; results: NickSyncRetryResult[] };
}
