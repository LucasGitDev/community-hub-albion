import type { LedgerEntryKind } from "@albion-hub/shared";

/**
 * Filtros do Extrato da guilda (TASK-099). O estado vive na URL: recarregar, voltar e mandar o link
 * preservam o recorte. Os nomes dos parâmetros são os da API (`userId`, `kind`, `currency`, `from`, `to`,
 * `eventId`), então a query da tela é a mesma query que vai para `/api/admin/ledger`.
 *
 * Nada aqui valida: a URL pode trazer lixo (`currency=dolar`), e o certo é a API responder com a mensagem
 * dela na tela, não a tela inventar outra. Por isso a leitura é crua e a escrita só omite o padrão.
 */
export interface FiltrosExtrato {
  /** Id da pessoa (`userId`). */
  pessoa: string | null;
  tipos: LedgerEntryKind[];
  /** `all`, `silver` ou `buffunfa`. Cru: pode vir qualquer coisa da URL. */
  moeda: string;
  /** Dia inicial `AAAA-MM-DD`, horário de Brasília. */
  de: string | null;
  /** Dia final `AAAA-MM-DD`, inclusivo. */
  ate: string | null;
  /** Id do evento (`eventId`). */
  evento: string | null;
}

export const LIMPO: FiltrosExtrato = { pessoa: null, tipos: [], moeda: "all", de: null, ate: null, evento: null };

const FUSO = "America/Sao_Paulo";
const formatoDia = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" });

export function filtrosDaUrl(params: URLSearchParams): FiltrosExtrato {
  return {
    pessoa: params.get("userId"),
    tipos: params.getAll("kind") as LedgerEntryKind[],
    moeda: params.get("currency") ?? "all",
    de: params.get("from"),
    ate: params.get("to"),
    evento: params.get("eventId"),
  };
}

/** Query do extrato: só o que difere do padrão. A mesma serve para a URL da página e para a API. */
export function filtrosParaQuery(filtros: FiltrosExtrato): URLSearchParams {
  const query = new URLSearchParams();
  if (filtros.pessoa) query.set("userId", filtros.pessoa);
  for (const tipo of filtros.tipos) query.append("kind", tipo);
  if (filtros.moeda && filtros.moeda !== "all") query.set("currency", filtros.moeda);
  if (filtros.de) query.set("from", filtros.de);
  if (filtros.ate) query.set("to", filtros.ate);
  if (filtros.evento) query.set("eventId", filtros.evento);
  return query;
}

/** Quantos grupos de filtro estão ativos. Período (dois campos) conta como um; tipos (vários) como um. */
export function contarFiltros(filtros: FiltrosExtrato): number {
  return [filtros.pessoa, filtros.tipos.length > 0, filtros.moeda !== "all", filtros.de || filtros.ate, filtros.evento].filter(Boolean).length;
}

/** Dia do calendário de Brasília (`AAAA-MM-DD`) no instante dado. Virada do dia é a meia-noite de Brasília. */
export function brasiliaHoje(agora: Date): string {
  return formatoDia.format(agora);
}

/** Soma dias a um dia `AAAA-MM-DD` em aritmética de calendário (não depende do fuso do navegador). */
function deslocar(dia: string, dias: number): string {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
}

export type AtalhoPeriodo = "hoje" | "7dias" | "30dias";

/** Atalhos do período. "7 dias" e "30 dias" incluem hoje: são dias de calendário, de hoje-6 e hoje-29 até hoje. */
export function periodoAtalho(atalho: AtalhoPeriodo, agora: Date): { de: string; ate: string } {
  const hoje = brasiliaHoje(agora);
  if (atalho === "hoje") return { de: hoje, ate: hoje };
  return { de: deslocar(hoje, atalho === "7dias" ? -6 : -29), ate: hoje };
}
