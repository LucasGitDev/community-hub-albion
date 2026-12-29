import type { BlacklistEntryView, BlacklistIdentifierKind, BlacklistMuralStatusView } from "@albion-hub/shared";

/**
 * Blacklist de pessoas no painel (TASK-114.02). Chamadas à API de `/api/admin/blacklist` (TASK-114.01). O erro guarda
 * o status e, no 409 de cadastro, os conflitos: a tela leva até a entrada que já tem o identificador sem perder o rascunho.
 */

export interface BlacklistConflict {
  kind: BlacklistIdentifierKind;
  value: string;
  entry: { id: string; displayName: string };
}

export class BlacklistApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly conflicts: BlacklistConflict[] = [],
  ) {
    super(message);
    this.name = "BlacklistApiError";
  }
}

export interface BlacklistPage {
  entries: BlacklistEntryView[];
  nextCursor: string | null;
}

export interface BlacklistIdentifierDraft {
  kind: BlacklistIdentifierKind;
  value: string;
}

export interface BlacklistCreateInput {
  displayName: string;
  publicText: string | null;
  internalNote: string | null;
  identifiers: BlacklistIdentifierDraft[];
}

export interface BlacklistEditInput {
  displayName?: string;
  publicText?: string | null;
  internalNote?: string | null;
  addIdentifiers?: BlacklistIdentifierDraft[];
  removeIdentifierIds?: string[];
}

const PAGE_SIZE = 50;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...init?.headers },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown; conflicts?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message : `Falha na requisição (HTTP ${res.status})`;
    throw new BlacklistApiError(message, res.status, Array.isArray(body?.conflicts) ? (body.conflicts as BlacklistConflict[]) : []);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Uma página da lista. `key` é a query (busca e filtro) montada por `listKey`; a paginação entra aqui. */
export function fetchBlacklistPage(key: string, options: { cursor?: string | null; signal?: AbortSignal } = {}): Promise<BlacklistPage> {
  const params = new URLSearchParams(key);
  params.set("limit", String(PAGE_SIZE));
  if (options.cursor) params.set("cursor", options.cursor);
  return request<BlacklistPage>(`/api/admin/blacklist?${params.toString()}`, { signal: options.signal });
}

export const fetchBlacklistEntry = (id: string): Promise<{ entry: BlacklistEntryView }> => request(`/api/admin/blacklist/${id}`);

/** Situação do mural no Discord (TASK-114.03). */
export const fetchBlacklistMural = (): Promise<{ mural: BlacklistMuralStatusView }> => request("/api/admin/blacklist/mural");

export const createBlacklistEntry = (body: BlacklistCreateInput): Promise<{ entry: BlacklistEntryView }> =>
  request("/api/admin/blacklist", { method: "POST", body: JSON.stringify(body) });

export const editBlacklistEntry = (id: string, body: BlacklistEditInput): Promise<{ entry: BlacklistEntryView }> =>
  request(`/api/admin/blacklist/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const removeBlacklistEntry = (id: string): Promise<{ entry: BlacklistEntryView }> => request(`/api/admin/blacklist/${id}`, { method: "DELETE" });
