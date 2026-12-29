import type { BanBlacklistView, BanRoleRemovalView, BanRoleView, MemberFilter, Role } from "@albion-hub/shared";
import { api } from "./http";

/** Lista de membros do admin (TASK-043) e disparo do import do Discord (TASK-042). */

export interface AdminMember {
  id: string;
  discordId: string;
  discordUsername: string;
  displayName: string | null;
  gameNick: string | null;
  guildTag: string | null;
  roles: Role[];
  /** Capacidades gravadas (TASK-052.03): o resumo de acesso ("Staff, ajustado", "N permissões") sai daqui. */
  capabilities: string[];
  /** Alvo protegido de banir e desbanir (TASK-052.02): admin ou com capacidade fora do conjunto Caller. */
  protected: boolean;
  createdAt: string;
  albion: { status: string | null; playerId: string | null; guildName: string | null; checkedAt: string | null };
  /** Banimento vigente (TASK-050); `null` = conta ativa. `roles`: cargos guardados no banimento (TASK-113), vazio em banido antigo. */
  ban: { bannedAt: string; reason: string; byName: string | null; roles: BanRoleView[] } | null;
  /** Data em que a limpeza diária viu a conta fora do servidor do Discord (TASK-049); `null` = está lá. */
  leftGuildAt: string | null;
}

export interface AdminMembersPage {
  members: AdminMember[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<MemberFilter, number>;
}

export interface MemberImportSummary {
  created: number;
  updated: number;
  skipped: number;
  conflicts: string[];
  albion: { found: number; notFound: number; unavailable: number; disabled: number };
}

export function fetchAdminMembers(query: { search: string; filter: MemberFilter; page: number }): Promise<AdminMembersPage> {
  const params = new URLSearchParams({ filter: query.filter, page: String(query.page) });
  if (query.search.trim()) params.set("search", query.search.trim());
  return api<AdminMembersPage>(`/api/admin/members?${params.toString()}`);
}

export const importDiscordMembers = (): Promise<MemberImportSummary> => api<MemberImportSummary>("/api/admin/members/import", { method: "POST" });

/** Gestão de um membro (TASK-045): conferir o nick no Albion, editar e escrever notas. */

export type AlbionCheck = AdminMember["albion"];

export interface UserNote {
  id: string;
  kind: "staff" | "system";
  body: string;
  createdAt: string;
  author: { id: string; name: string } | null;
}

/** Confere o nick na API do Albion agora e devolve o bloco atualizado da linha, mais o nick vigente (TASK-118: pode ter ganho a grafia do jogo). */
export const checkMemberAlbion = (userId: string): Promise<{ albion: AlbionCheck; gameNick: string | null }> =>
  api<{ albion: AlbionCheck; gameNick: string | null }>(`/api/admin/members/${userId}/albion-check`, { method: "POST" });

export const updateMember = (userId: string, body: { nick: string; guildTag: string }): Promise<{ nick: string; guildTag: string | null; note: UserNote | null }> =>
  api(`/api/admin/members/${userId}`, { method: "PATCH", body: JSON.stringify(body) });

export const fetchMemberNotes = (userId: string): Promise<{ notes: UserNote[] }> => api(`/api/admin/members/${userId}/notes`);

export const addMemberNote = (userId: string, body: string): Promise<{ note: UserNote }> =>
  api(`/api/admin/members/${userId}/notes`, { method: "POST", body: JSON.stringify({ body }) });

/** Banimento de jogador (TASK-050). Banir exige motivo; desbanir é o único caminho de volta. */
export interface BanResponse {
  ban: { bannedAt: string; banReason: string; bannedByName: string | null };
  /** Resultado da remoção de cargos (TASK-113). Falha do Discord não vira erro: o banimento já vale. */
  roleRemoval: BanRoleRemovalView;
  /** O que o banimento fez com a blacklist (TASK-114.01, BL2). `null` sem `blacklist:manage`: a resposta não traz nada da lista. */
  blacklist: BanBlacklistView | null;
}

/** `publicText` é o texto do mural, opcional (BL7). O motivo vai como nota interna e nunca vira mural sozinho. */
export const banMember = (userId: string, reason: string, publicText: string | null): Promise<BanResponse> =>
  api(`/api/admin/members/${userId}/ban`, { method: "POST", body: JSON.stringify({ reason, publicText }) });

/** Tenta de novo tirar os cargos de um banido (TASK-113). Só repete o que não saiu; o que saiu não volta a ser tentado. */
export const retryBanRoles = (userId: string): Promise<{ roleRemoval: BanRoleRemovalView }> => api(`/api/admin/members/${userId}/ban/roles/retry`, { method: "POST" });

/** Desbanir devolve o acesso. Os cargos não voltam (BL3): a resposta traz os que saíram, para devolver à mão. */
export const unbanMember = (userId: string): Promise<{ removedRoles: BanRoleView[] }> => api(`/api/admin/members/${userId}/ban`, { method: "DELETE" });

/**
 * Estado atual de uma pessoa para o diálogo de banir. `unbanned` quer dizer que ela existe e não está banida
 * (desbanida por outra pessoa); `missing` quer dizer que a busca não a achou, e isso é erro de atualização.
 */
export type BanState = { state: "banned"; ban: NonNullable<AdminMember["ban"]> } | { state: "unbanned" } | { state: "missing" };

export async function fetchBanState(member: AdminMember): Promise<BanState> {
  const banidos = await fetchAdminMembers({ search: member.discordUsername, filter: "banidos", page: 1 });
  const hit = banidos.members.find((m) => m.id === member.id);
  if (hit?.ban) return { state: "banned", ban: hit.ban };
  const todos = await fetchAdminMembers({ search: member.discordUsername, filter: "todos", page: 1 });
  const same = todos.members.find((m) => m.id === member.id);
  return same && !same.ban ? { state: "unbanned" } : { state: "missing" };
}
