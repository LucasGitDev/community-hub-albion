import type { LedgerEntryKind } from "@albion-hub/shared";

/**
 * Filtros do Extrato da guilda (TASK-099). O estado vive na URL: recarregar, voltar e mandar o link
 * preservam o recorte. Os nomes dos parâmetros são os da API (`userId`, `kind`, `currency`, `from`, `to`,
 * `eventId`), então a query da tela é a mesma query que vai para `/api/admin/ledger`.
 *
 * Nada aqui valida: a URL pode trazer lixo (`currency=dolar`), e o certo é a API responder com a mensagem
 * dela na tela, não a tela inventar outra. Por isso a leitura é crua e a escrita só omite o padrão.
 */
export interface LedgerFilters {
  /** Id da pessoa (`userId`). */
  person: string | null;
  kinds: LedgerEntryKind[];
  /** `all`, `silver` ou `buffunfa`. Cru: pode vir qualquer coisa da URL. */
  currency: string;
  /** Dia inicial `AAAA-MM-DD`, horário de Brasília. */
  from: string | null;
  /** Dia final `AAAA-MM-DD`, inclusivo. */
  to: string | null;
  /** Id do evento (`eventId`). */
  event: string | null;
}

export const CLEAR_FILTERS: LedgerFilters = { person: null, kinds: [], currency: "all", from: null, to: null, event: null };

const TIME_ZONE = "America/Sao_Paulo";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export function filtersFromUrl(params: URLSearchParams): LedgerFilters {
  return {
    person: params.get("userId"),
    kinds: params.getAll("kind") as LedgerEntryKind[],
    currency: params.get("currency") ?? "all",
    from: params.get("from"),
    to: params.get("to"),
    event: params.get("eventId"),
  };
}

/** Query do extrato: só o que difere do padrão. A mesma serve para a URL da página e para a API. */
export function filtersToQuery(filters: LedgerFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.person) query.set("userId", filters.person);
  for (const kind of filters.kinds) query.append("kind", kind);
  if (filters.currency && filters.currency !== "all") query.set("currency", filters.currency);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.event) query.set("eventId", filters.event);
  return query;
}

/** Quantos grupos de filtro estão ativos. Período (dois campos) conta como um; tipos (vários) como um. */
export function countActiveFilters(filters: LedgerFilters): number {
  return [filters.person, filters.kinds.length > 0, filters.currency !== "all", filters.from || filters.to, filters.event].filter(Boolean).length;
}

/** Dia do calendário de Brasília (`AAAA-MM-DD`) no instante dado. Virada do dia é a meia-noite de Brasília. */
export function brasiliaToday(now: Date): string {
  return dayFormat.format(now);
}

/** Soma dias a um dia `AAAA-MM-DD` em aritmética de calendário (não depende do fuso do navegador). */
function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export type PeriodShortcut = "hoje" | "7dias" | "30dias";

/** Atalhos do período. "7 dias" e "30 dias" incluem hoje: são dias de calendário, de hoje-6 e hoje-29 até hoje. */
export function periodShortcut(shortcut: PeriodShortcut, now: Date): { from: string; to: string } {
  const today = brasiliaToday(now);
  if (shortcut === "hoje") return { from: today, to: today };
  return { from: shiftDay(today, shortcut === "7dias" ? -6 : -29), to: today };
}
