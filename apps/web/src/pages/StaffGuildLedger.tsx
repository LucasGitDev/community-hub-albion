import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Download, Loader2, Receipt } from "lucide-react";
import { toast } from "sonner";
import { fetchEventBoard } from "@/api/events";
import { errorText } from "@/api/http";
import { downloadGuildLedgerCsv, fetchGuildLedgerPage, type GuildLedgerRowView } from "@/api/guild-ledger";
import { EmptyState, Panel } from "@/components/display";
import { LedgerTable } from "@/components/ledger";
import { GuildLedgerEntryDialog } from "@/components/GuildLedgerEntryDialog";
import { GuildLedgerFilters } from "@/components/GuildLedgerFilters";
import { ListError, ListSkeleton, MoreError, PagedFooter } from "@/components/paged-list";
import type { ChosenEvent, ChosenPerson } from "@/components/filter-controls";
import { Button } from "@/components/ui/button";
import { countActiveFilters, filtersFromUrl, filtersToQuery, type LedgerFilters } from "@/lib/guild-ledger-filters";
import { usePagedList, type PagedPage } from "@/lib/use-paged-list";

const HIGHLIGHT_MS = 2500;

const LOAD_ERROR = "Não foi possível carregar o extrato.";
const MORE_ERROR = "Não foi possível carregar mais lançamentos.";

/** Uma página do extrato para a chave da URL. Função de módulo: a lista recarrega só quando a chave muda. */
const fetchLedgerPage = (key: string, options: { cursor?: string | null; signal: AbortSignal }): Promise<PagedPage<GuildLedgerRowView>> =>
  fetchGuildLedgerPage(new URLSearchParams(key), { cursor: options.cursor, signal: options.signal }).then((page) => ({ items: page.entries, nextCursor: page.nextCursor }));

/**
 * Extrato da guilda (TASK-099): todos os lançamentos de prata e Buffunfa, do mais novo para o mais antigo.
 * Só leitura. Os filtros vivem na URL (mesmos nomes da API), então recarregar, voltar e compartilhar o link
 * mantêm o recorte. Não há total somado entre moedas.
 */
export function StaffGuildLedger() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromUrl(params), [params]);
  const query = filtersToQuery(filters);
  const key = query.toString();
  const hasFilter = countActiveFilters(filters) > 0;

  const { current, loadingMore, loadMore, retry } = usePagedList<GuildLedgerRowView>({
    key,
    fetchPage: fetchLedgerPage,
    loadError: LOAD_ERROR,
    moreError: MORE_ERROR,
  });
  const [downloading, setDownloading] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [chosenPerson, setChosenPerson] = useState<ChosenPerson | null>(null);
  const [chosenEvent, setChosenEvent] = useState<ChosenEvent | null>(null);
  // Botão que abriu o detalhe: o foco volta a ele quando o diálogo fecha.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cancela o timer do destaque ao sair da tela.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  // Rola até o lançamento destacado. Sem rolagem animada para quem pediu menos movimento.
  useEffect(() => {
    if (!highlight) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(`lancamento-${highlight}`)?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
  }, [highlight]);

  // Nome do evento quando ele vem da URL (link da Central ou do Acerto) e nenhuma linha ainda o mostrou.
  useEffect(() => {
    if (!filters.event || chosenEvent?.id === filters.event) return;
    let alive = true;
    fetchEventBoard()
      .then((board) => {
        const found = board.events.find((e) => e.id === filters.event);
        if (alive && found) setChosenEvent({ id: found.id, name: found.name, code: found.code });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [filters.event, chosenEvent?.id]);

  function change(patch: Partial<LedgerFilters>) {
    setParams(filtersToQuery({ ...filters, ...patch }));
  }

  function clearFilters() {
    setChosenPerson(null);
    setChosenEvent(null);
    setParams(new URLSearchParams());
  }

  function showDetail(id: string) {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetail(id);
  }

  function openEntry(id: string) {
    // "ver original" / "ver estorno" da lista: rola até a linha se ela está carregada; senão abre o detalhe.
    if (current?.items.some((e) => e.id === id)) {
      setDetail(null);
      setHighlight(id);
      return;
    }
    showDetail(id);
  }

  async function exportCsv() {
    setDownloading(true);
    try {
      await downloadGuildLedgerCsv(query);
    } catch (e) {
      toast.error(errorText(e, "Não foi possível baixar o CSV."));
    } finally {
      setDownloading(false);
    }
  }

  // Nome da pessoa vindo da URL: o escolhido na busca, depois o que a lista já mostrou para esse id. Sem
  // nenhuma linha, o próprio extrato filtrado por `userId` (limite 1) diz o nome; só então o texto genérico.
  const personFromRows = filters.person ? current?.items.find((e) => e.person.id === filters.person)?.person.name : undefined;
  const [personFetched, setPersonFetched] = useState<ChosenPerson | null>(null);
  useEffect(() => {
    if (!filters.person || personFromRows || chosenPerson?.id === filters.person) return;
    let alive = true;
    const id = filters.person;
    fetchGuildLedgerPage(new URLSearchParams({ userId: id }), { limit: 1 })
      .then((page) => {
        const found = page.entries[0];
        if (alive && found) setPersonFetched({ id, name: found.person.name });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [filters.person, personFromRows, chosenPerson?.id]);
  const person: ChosenPerson | null = filters.person
    ? chosenPerson?.id === filters.person
      ? chosenPerson
      : personFromRows
        ? { id: filters.person, name: personFromRows }
        : personFetched?.id === filters.person
          ? personFetched
          : { id: filters.person, name: "Pessoa escolhida" }
    : null;
  const eventFromRows = current?.items.find((e) => e.event?.id === filters.event)?.event;
  const event: ChosenEvent | null = filters.event
    ? chosenEvent?.id === filters.event
      ? chosenEvent
      : (eventFromRows ?? { id: filters.event, name: "Evento escolhido", code: "" })
    : null;

  const canExport = !!current && !current.error && current.items.length > 0 && !downloading;

  return (
    <>
      {/* Cabeçalho próprio (mesmas classes do PageHeader): o botão de CSV fica na linha do título também no celular. */}
      <header className="mb-6 border-b pb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 max-w-2xl">
            <h1 className="text-xl font-semibold">Extrato da guilda</h1>
            <p className="mt-1 text-muted-foreground">Quem recebeu e quem pagou em prata e Buffunfa, com os estornos. Só leitura.</p>
          </div>
          <Button type="button" variant="outline" aria-label={downloading ? "Baixando CSV" : "Exportar CSV"} className="press size-11 shrink-0 md:h-9 md:w-auto md:px-4" onClick={() => void exportCsv()} disabled={!canExport}>
            {downloading ? <Loader2 className="animate-spin" /> : <Download />}
            <span className="hidden md:inline">{downloading ? "Baixando CSV" : "Exportar CSV"}</span>
          </Button>
        </div>
      </header>

      <div className="space-y-4">
        <GuildLedgerFilters
          filters={filters}
          onChange={change}
          onClear={clearFilters}
          person={person}
          event={event}
          onPickPerson={(p) => {
            setChosenPerson(p);
            change({ person: p?.id ?? null });
          }}
          onPickEvent={(e) => {
            setChosenEvent(e);
            change({ event: e?.id ?? null });
          }}
          expanded={mobileOpen}
          onToggle={() => setMobileOpen((open) => !open)}
        />

        <Panel title="Lançamentos" titleId="guild-ledger-title" className="overflow-hidden">
          <Content
            current={current}
            hasFilter={hasFilter}
            highlight={highlight}
            loadingMore={loadingMore}
            onRetry={retry}
            onClear={clearFilters}
            onMore={loadMore}
            onOpenEntry={openEntry}
            onShowDetail={showDetail}
          />
        </Panel>
      </div>

      <GuildLedgerEntryDialog entryId={detail} onClose={() => setDetail(null)} returnFocusRef={returnFocusRef} />
    </>
  );
}

function Content({
  current,
  hasFilter,
  highlight,
  loadingMore,
  onRetry,
  onClear,
  onMore,
  onOpenEntry,
  onShowDetail,
}: {
  current: { items: GuildLedgerRowView[]; nextCursor: string | null; error: string | null; moreError: string | null } | null;
  hasFilter: boolean;
  highlight: string | null;
  loadingMore: boolean;
  onRetry: () => void;
  onClear: () => void;
  onMore: () => void;
  onOpenEntry: (id: string) => void;
  onShowDetail: (id: string) => void;
}) {
  if (!current) return <ListSkeleton label="Carregando lançamentos" />;

  // Erro de filtro (parâmetro inválido na URL) traz a mensagem da API e a saída "Limpar filtros".
  if (current.error) return <ListError message={current.error} onRetry={onRetry} onClear={hasFilter ? onClear : undefined} />;

  if (current.items.length === 0) {
    return hasFilter ? (
      <div className="p-5">
        <EmptyState
          icon={<Receipt />}
          title="Nenhum lançamento com esses filtros."
          description="Tire um filtro ou troque o período para ver mais. O botão Limpar filtros fica acima da lista."
        />
      </div>
    ) : (
      <div className="p-5">
        <EmptyState icon={<Receipt />} title="Nenhum lançamento ainda." description="Cada movimento de prata e Buffunfa da guilda aparece aqui, do mais novo para o mais antigo." />
      </div>
    );
  }

  const count = current.items.length;
  return (
    <>
      <LedgerTable entries={current.items} showAuthor guild={{ highlightId: highlight, onOpenEntry, onShowDetail }} />
      {current.moreError && <MoreError message={current.moreError} onRetry={onMore} loading={loadingMore} />}
      <PagedFooter
        countText={`${count} ${count === 1 ? "lançamento" : "lançamentos"}${current.nextCursor ? " carregados" : " no total"}`}
        hasMore={!!current.nextCursor}
        loadingMore={loadingMore}
        loadingText="Carregando mais lançamentos"
        onMore={onMore}
      />
    </>
  );
}
