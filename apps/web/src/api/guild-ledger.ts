import type { GuildLedgerEntryDto, GuildLedgerPageDto } from "@albion-hub/shared";
import { api } from "./http";

/**
 * Extrato geral da guilda (TASK-099), lido pela staff. Leitura apenas: nenhuma chamada daqui escreve no
 * ledger. Prata e Buffunfa chegam na mesma lista, cada uma com a sua moeda; nunca há total somado.
 *
 * Valor chega em string e **vira bigint na borda** (Q20), como no extrato do membro.
 */
export interface GuildLedgerRowView extends Omit<GuildLedgerEntryDto, "amount"> {
  amount: bigint;
}

export interface GuildLedgerPageView {
  entries: GuildLedgerRowView[];
  nextCursor: string | null;
}

const PAGE_SIZE = 50;

const toView = (page: GuildLedgerPageDto): GuildLedgerPageView => ({
  entries: page.entries.map((e) => ({ ...e, amount: BigInt(e.amount) })),
  nextCursor: page.nextCursor,
});

/** Uma página do extrato. `query` são só os filtros; paginação e tamanho entram aqui. */
export function fetchGuildLedgerPage(query: URLSearchParams, options: { cursor?: string | null; signal?: AbortSignal; limit?: number } = {}): Promise<GuildLedgerPageView> {
  const params = new URLSearchParams(query);
  params.set("limit", String(options.limit ?? PAGE_SIZE));
  if (options.cursor) params.set("cursor", options.cursor);
  return api<GuildLedgerPageDto>(`/api/admin/ledger?${params.toString()}`, { signal: options.signal }).then(toView);
}

/** Um lançamento pelo id (o original de um estorno que não está na lista). `null` se não existe mais. */
export async function fetchGuildLedgerEntry(id: string, signal?: AbortSignal): Promise<GuildLedgerRowView | null> {
  const page = await fetchGuildLedgerPage(new URLSearchParams({ entryId: id }), { limit: 1, signal });
  return page.entries[0] ?? null;
}

/**
 * Baixa o CSV com os mesmos filtros da tela. Falha do servidor vira erro com a mensagem dela; falha no meio
 * do envio também vira erro (o `blob()` rejeita), e nesse caso nada é baixado: arquivo pela metade não sai.
 */
export async function downloadGuildLedgerCsv(query: URLSearchParams): Promise<void> {
  const res = await fetch(`/api/admin/ledger.csv?${query.toString()}`, { credentials: "same-origin", headers: { Accept: "text/csv" } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    throw new Error(typeof body?.message === "string" ? body.message : `Não foi possível baixar o CSV (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const fileName = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "extrato-da-guilda.csv";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
