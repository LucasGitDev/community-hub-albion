import type { PendingSettlementDto } from "@albion-hub/shared";
import { brasiliaToday } from "@/lib/guild-ledger-filters";

/**
 * Filtros da página de levas (TASK-103) na URL. Os nomes dos parâmetros são os da API (`eventId`, `userId`,
 * `from`, `to`, `situation`), e a query que vai para a API sai daqui só com o que difere do padrão. A leva
 * aberta (`leva` e `levaEvento`) fica na URL e é ignorada pela query: a API recusa parâmetro desconhecido.
 */
export interface LootSplitFilters {
  /** Id do evento (`eventId`). */
  event: string | null;
  /** Id da pessoa que recebeu (`userId`). Só a staff escolhe; o caller não tem a busca de membros. */
  person: string | null;
  /** Dia inicial `AAAA-MM-DD`, horário de Brasília. */
  from: string | null;
  /** Dia final `AAAA-MM-DD`, inclusivo. */
  to: string | null;
  /** Situação crua da URL: `all` (padrão), `pending`, `confirmed`, `paid_undone` ou `reversed`. */
  situation: string;
}

export const CLEAR_LOOT_SPLIT_FILTERS: LootSplitFilters = { event: null, person: null, from: null, to: null, situation: "all" };

export const SITUATION_OPTIONS: { id: string; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "pending", label: "Falta dividir" },
  { id: "confirmed", label: "Confirmada" },
  { id: "paid_undone", label: "Com pago no jogo desfeito" },
  { id: "reversed", label: "Estornada" },
];

export function lootSplitFiltersFromUrl(params: URLSearchParams): LootSplitFilters {
  return {
    event: params.get("eventId"),
    person: params.get("userId"),
    from: params.get("from"),
    to: params.get("to"),
    situation: params.get("situation") ?? "all",
  };
}

/** Query da página e das duas rotas: só o que difere do padrão, com os nomes da API. */
export function lootSplitFiltersToQuery(filters: LootSplitFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.event) query.set("eventId", filters.event);
  if (filters.person) query.set("userId", filters.person);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.situation && filters.situation !== "all") query.set("situation", filters.situation);
  return query;
}

/** Quantos grupos de filtro estão ativos. Período (dois campos) conta como um. */
export function countActiveLootSplitFilters(filters: LootSplitFilters): number {
  return [filters.event, filters.person, filters.from || filters.to, filters.situation !== "all"].filter(Boolean).length;
}

export function situationLabel(situation: string): string {
  return SITUATION_OPTIONS.find((option) => option.id === situation)?.label ?? "Todas";
}

/**
 * Há quanto tempo o evento foi finalizado, em dias de calendário de Brasília: "hoje", "há 1 dia", "há 5 dias".
 * `now` entra de fora para o teste poder fixar o dia.
 */
export function daysAgoText(finishedAtIso: string, now: Date): string {
  const days = Math.round((Date.parse(`${brasiliaToday(now)}T00:00:00Z`) - Date.parse(`${brasiliaToday(new Date(finishedAtIso))}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return "hoje";
  return days === 1 ? "há 1 dia" : `há ${days} dias`;
}

/** Motivo de uma pendência: sem nenhum split, ou com um rascunho que ainda não foi confirmado. */
export function pendingReasonLabel(kind: PendingSettlementDto["kind"]): string {
  return kind === "draft" ? "Rascunho não confirmado" : "Sem split";
}

/** Texto do botão que leva à aba Acerto do evento. */
export function pendingActionLabel(kind: PendingSettlementDto["kind"]): string {
  return kind === "draft" ? "Continuar rascunho" : "Dividir";
}
