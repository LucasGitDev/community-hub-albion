import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Check, Pencil, Receipt, RotateCcw, Scissors, Undo2 } from "lucide-react";
import { canSettleAnyEvent, confirmedAppliesTo, pendingAppliesTo, type EventDto, type LootSplitBoardItemDto, type LootSplitBoardSituation, type PendingSettlementDto } from "@albion-hub/shared";
import { fetchEventBoard } from "@/api/events";
import { fetchLootSplitPage, fetchPendingSettlements } from "@/api/loot-splits";
import { useCurrentUser } from "@/auth/AuthProvider";
import { Amount, EmptyState, PageHeader, Panel, Pill } from "@/components/display";
import { EventCode } from "@/components/events";
import { LootSplitDialog, type LootSplitTarget } from "@/components/LootSplitDialog";
import { LootSplitFilters } from "@/components/LootSplitFilters";
import type { ChosenEvent, ChosenPerson } from "@/components/filter-controls";
import { ListError, ListSkeleton, MoreError, PagedFooter } from "@/components/paged-list";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { daysAgoText, lootSplitFiltersFromUrl, lootSplitFiltersToQuery, pendingActionLabel, pendingReasonLabel, type LootSplitFilters as FilterState } from "@/lib/loot-split-filters";
import { usePagedList, type PagedPage } from "@/lib/use-paged-list";
import { cn } from "@/lib/utils";

const PENDING_ERROR = "Não foi possível carregar a fila.";
const BOARD_ERROR = "Não foi possível carregar as levas.";
const BOARD_MORE_ERROR = "Não foi possível carregar mais levas.";

/** Funções de módulo: as duas listas recarregam só quando a query muda. */
const fetchPendingPage = (key: string, options: { signal: AbortSignal }): Promise<PagedPage<PendingSettlementDto>> =>
  fetchPendingSettlements(new URLSearchParams(key), { signal: options.signal }).then((page) => ({ items: page.pending, nextCursor: null }));

const fetchBoardPage = (key: string, options: { cursor?: string | null; signal: AbortSignal }): Promise<PagedPage<LootSplitBoardItemDto>> =>
  fetchLootSplitPage(new URLSearchParams(key), { cursor: options.cursor, signal: options.signal }).then((page) => ({ items: page.splits, nextCursor: page.nextCursor }));

/**
 * Página de levas (TASK-103): o que falta dividir e o histórico de todas as levas confirmadas, para achar qualquer
 * divisão sem procurar o evento. Só leitura. Os filtros vivem na URL, como no extrato; a leva aberta também
 * (`leva` e `levaEvento`), para o link abrir o mesmo diálogo. Staff e admin veem tudo; o caller vê só os próprios eventos.
 */
export function StaffLootSplits() {
  const { ability, user } = useCurrentUser();
  const seesAll = canSettleAnyEvent(ability);
  // Busca de pessoa usa a lista de membros (`read MemberProfile`), que o caller não tem. Sem ela, o filtro some e a URL não o aplica.
  const canPickPerson = ability.can("read", "MemberProfile");
  const [params, setParams] = useSearchParams();
  const filters = useMemo<FilterState>(() => {
    const fromUrl = lootSplitFiltersFromUrl(params);
    return canPickPerson ? fromUrl : { ...fromUrl, person: null };
  }, [params, canPickPerson]);
  const key = lootSplitFiltersToQuery(filters).toString();
  const situation = filters.situation as LootSplitBoardSituation;
  const showPending = pendingAppliesTo({ situation, userId: filters.person ?? undefined });
  const showConfirmed = confirmedAppliesTo({ situation });
  const hasFilter = filters.event !== null || filters.person !== null || filters.from !== null || filters.to !== null || filters.situation !== "all";

  const pending = usePagedList<PendingSettlementDto>({ key, enabled: showPending, fetchPage: fetchPendingPage, loadError: PENDING_ERROR, moreError: PENDING_ERROR });
  const board = usePagedList<LootSplitBoardItemDto>({ key, enabled: showConfirmed, fetchPage: fetchBoardPage, loadError: BOARD_ERROR, moreError: BOARD_MORE_ERROR });

  const [mobileOpen, setMobileOpen] = useState(false);
  const [chosenPerson, setChosenPerson] = useState<ChosenPerson | null>(null);
  const [chosenEvent, setChosenEvent] = useState<ChosenEvent | null>(null);
  const [fetchedEvent, setFetchedEvent] = useState<ChosenEvent | null>(null);
  const [now] = useState(() => new Date());
  // Botão "Ver quem recebeu" que abriu a leva: o foco volta para ele ao fechar.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const levaSplitId = params.get("leva");
  const levaEventId = params.get("levaEvento");

  // Nome e código do evento: primeiro o que a própria lista já mostra, depois a escolha, e só então a Central.
  const listedEvent = (id: string): ChosenEvent | null => {
    const row = board.current?.items.find((item) => item.eventId === id) ?? pending.current?.items.find((item) => item.eventId === id);
    return row ? { id, name: row.eventName, code: row.eventCode } : null;
  };
  const eventLabel = (id: string): ChosenEvent | null => (chosenEvent?.id === id ? chosenEvent : listedEvent(id) ?? (fetchedEvent?.id === id ? fetchedEvent : null));
  const wantedEvent = filters.event ?? levaEventId;
  const needsEventName = !!wantedEvent && eventLabel(wantedEvent) === null;

  useEffect(() => {
    if (!needsEventName || !wantedEvent) return;
    let alive = true;
    fetchEventBoard()
      .then((boardData) => {
        const found = boardData.events.find((e) => e.id === wantedEvent);
        if (alive && found) setFetchedEvent({ id: found.id, name: found.name, code: found.code });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [needsEventName, wantedEvent]);

  const personLabel: ChosenPerson | null = filters.person ? (chosenPerson?.id === filters.person ? chosenPerson : { id: filters.person, name: "Pessoa escolhida" }) : null;
  const eventChip: ChosenEvent | null = filters.event ? (eventLabel(filters.event) ?? { id: filters.event, name: "Evento escolhido", code: "" }) : null;

  /** Nome e código para o diálogo da leva, quando a tela já os conhece. */
  function nameOf(eventId: string): { eventName?: string; eventCode?: string } {
    const label = eventLabel(eventId);
    return label ? { eventName: label.name, eventCode: label.code } : {};
  }

  function change(patch: Partial<FilterState>) {
    setParams(lootSplitFiltersToQuery({ ...filters, ...patch }));
  }

  function clearFilters() {
    setChosenPerson(null);
    setChosenEvent(null);
    setParams(new URLSearchParams());
  }

  function openLeva(eventId: string, splitId: string, trigger: HTMLElement) {
    returnFocusRef.current = trigger;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("leva", splitId);
      next.set("levaEvento", eventId);
      return next;
    });
  }

  // Replace: a entrada com a leva aberta é trocada pela fechada, então o voltar não a reabre.
  function closeLeva() {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("leva");
        next.delete("levaEvento");
        return next;
      },
      { replace: true },
    );
  }

  const levaOpen = !!levaSplitId && !!levaEventId;
  // Borda de aviso só quando a fila tem itens: sem itens, carregando ou com erro, o bloco fica neutro.
  const hasPending = !!pending.current && !pending.current.error && pending.current.items.length > 0;
  useEffect(() => {
    if (levaOpen || !returnFocusRef.current) return;
    returnFocusRef.current.focus();
    returnFocusRef.current = null;
  }, [levaOpen]);

  // Quem não é staff só escolhe entre os próprios eventos. A lista da Central é de todos; o filtro é só de exibição.
  const allowEvent = seesAll ? undefined : (e: EventDto) => e.ownerUserId === user.id;
  const target: LootSplitTarget | null = levaSplitId && levaEventId ? { eventId: levaEventId, splitId: levaSplitId, ...nameOf(levaEventId) } : null;

  const subtitle = seesAll ? "O que falta dividir e as levas já confirmadas." : "O que falta dividir e as levas já confirmadas nos seus eventos.";

  return (
    <>
      <PageHeader title="Loot splits" description={subtitle} />

      <div className="space-y-4">
        <LootSplitFilters
          filters={filters}
          onChange={change}
          onClear={clearFilters}
          canPickPerson={canPickPerson}
          person={personLabel}
          onPickPerson={(p) => {
            setChosenPerson(p);
            change({ person: p?.id ?? null });
          }}
          event={eventChip}
          onPickEvent={(e) => {
            setChosenEvent(e);
            change({ event: e?.id ?? null });
          }}
          allowEvent={allowEvent}
          expanded={mobileOpen}
          onToggle={() => setMobileOpen((open) => !open)}
        />

        {showPending && (
          <Panel
            title="Falta dividir"
            titleId="loot-pending-title"
            className={cn("overflow-hidden", hasPending && "border-warning")}
            action={pending.current?.items.length ? <Pill tone="warning">{pending.current.items.length === 1 ? "1 pendente" : `${pending.current.items.length} pendentes`}</Pill> : undefined}
          >
            {!pending.current ? (
              <ListSkeleton label="Carregando a fila" rows={2} />
            ) : pending.current.error ? (
              <ListError message={pending.current.error} onRetry={pending.retry} />
            ) : pending.current.items.length === 0 ? (
              <p className="px-5 py-3 text-sm text-muted-foreground">{hasFilter ? "Nenhuma pendência com esses filtros." : "Nada pendente"}</p>
            ) : (
              <PendingTable items={pending.current.items} now={now} />
            )}
          </Panel>
        )}

        {showConfirmed && (
          <Panel title="Levas confirmadas" titleId="loot-paid-title" className="overflow-hidden">
            {!board.current ? (
              <ListSkeleton label="Carregando as levas" />
            ) : board.current.error ? (
              <ListError message={board.current.error} onRetry={board.retry} onClear={hasFilter ? clearFilters : undefined} />
            ) : board.current.items.length === 0 ? (
              <div className="p-5">
                {hasFilter ? (
                  <EmptyState icon={<Receipt />} title="Nenhuma leva com esses filtros." description="Tire um filtro ou troque o período para ver mais." />
                ) : (
                  <EmptyState icon={<Receipt />} title="Nenhuma leva confirmada ainda." description="Cada leva confirmada aparece aqui, da mais nova para a mais antiga." />
                )}
              </div>
            ) : (
              <>
                <PaidTable items={board.current.items} onOpen={openLeva} />
                {board.current.moreError && <MoreError message={board.current.moreError} onRetry={board.loadMore} loading={board.loadingMore} />}
                <PagedFooter
                  countText={`${board.current.items.length} ${board.current.items.length === 1 ? "leva" : "levas"}${board.current.nextCursor ? " carregadas" : " no total"}`}
                  hasMore={!!board.current.nextCursor}
                  loadingMore={board.loadingMore}
                  loadingText="Carregando mais levas"
                  onMore={board.loadMore}
                />
              </>
            )}
          </Panel>
        )}
      </div>

      {target && <LootSplitDialog key={`${target.eventId}:${target.splitId}`} target={target} onClose={closeLeva} />}
    </>
  );
}

/** Falta dividir: o evento e há quanto tempo foi finalizado; o motivo; e o botão que leva à aba Acerto. */
function PendingTable({ items, now }: { items: PendingSettlementDto[]; now: Date }) {
  return (
    <Table className="max-sm:block">
      <TableHeader className="max-sm:hidden">
        <TableRow className="hover:bg-transparent">
          <TableHead>Evento</TableHead>
          <TableHead className="hidden sm:table-cell">Motivo</TableHead>
          <TableHead className="text-right">
            <span className="sr-only">Ação</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="max-sm:block">
        {items.map((item) => (
          <TableRow key={item.eventId} className="max-sm:block">
            <TableCell className="min-w-0 whitespace-normal max-sm:block max-sm:w-full">
              <p className="font-medium break-words">
                {item.eventName} <EventCode code={item.eventCode} className="text-xs text-muted-foreground" />
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {daysAgoText(item.finishedAt, now)} · finalizado em {formatDateTime(item.finishedAt)}
              </p>
              {/* Abaixo de sm o motivo desce para cá: a coluna só existe a partir dele. */}
              <div className="mt-1.5 sm:hidden">
                <ReasonPill kind={item.kind} />
              </div>
            </TableCell>
            <TableCell className="hidden sm:table-cell">
              <ReasonPill kind={item.kind} />
            </TableCell>
            <TableCell className="text-right max-sm:block max-sm:w-full max-sm:pt-0 max-sm:text-left">
              <Button asChild variant="outline" size="sm" className="press max-sm:min-h-11 md:h-8">
                <Link to={`/staff/eventos?evento=${item.eventId}`} aria-label={`${pendingActionLabel(item.kind)} no evento ${item.eventName}`}>
                  {pendingActionLabel(item.kind)}
                </Link>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ReasonPill({ kind }: { kind: PendingSettlementDto["kind"] }) {
  return (
    <Pill tone="neutral" icon={kind === "draft" ? <Pencil aria-hidden /> : <Scissors aria-hidden />}>
      {pendingReasonLabel(kind)}
    </Pill>
  );
}

/**
 * Pagos: uma leva por linha, da mais nova para a mais antiga. Abaixo de lg, as colunas de pagamento descem para o
 * evento (como o extrato no celular), e o total fica na linha do nome. Estornada não mostra valor de pagamento.
 */
function PaidTable({ items, onOpen }: { items: LootSplitBoardItemDto[]; onOpen: (eventId: string, splitId: string, trigger: HTMLElement) => void }) {
  return (
    <Table className="max-md:block">
      <TableHeader className="max-md:hidden">
        <TableRow className="hover:bg-transparent">
          <TableHead>Evento</TableHead>
          <TableHead className="hidden text-right md:table-cell">Total</TableHead>
          <TableHead className="hidden lg:table-cell">No jogo</TableHead>
          <TableHead className="hidden lg:table-cell">Na carteira</TableHead>
          <TableHead className="hidden lg:table-cell">Situação</TableHead>
          <TableHead className="text-right">
            <span className="sr-only">Ação</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="max-md:block">
        {items.map((item) => (
          <PaidRow key={item.id} item={item} onOpen={onOpen} />
        ))}
      </TableBody>
    </Table>
  );
}

function PaidRow({ item, onOpen }: { item: LootSplitBoardItemDto; onOpen: (eventId: string, splitId: string, trigger: HTMLElement) => void }) {
  const reversed = item.situation === "reversed";
  const total = <Amount currency="silver" value={BigInt(item.totalSilver)} className={cn("font-semibold", reversed && "text-muted-foreground line-through")} />;
  const inGame = reversed ? "—" : <PaidPart people={item.paidInGame.people} silver={item.paidInGame.silver} />;
  const inWallet = reversed ? "—" : <PaidPart people={item.inWallet.people} silver={item.inWallet.silver} />;
  const confirmed = `Leva ${item.number} · ${formatDateTime(item.confirmedAt)} · confirmou ${item.confirmedByNick ?? "—"}`;

  return (
    <TableRow className="max-md:block">
      <TableCell className="min-w-0 whitespace-normal max-md:block max-md:w-full">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 font-medium break-words">
            {item.eventName} <EventCode code={item.eventCode} className="text-xs text-muted-foreground" />
          </p>
          <span className="shrink-0 md:hidden">{total}</span>
        </div>
        <p className="mt-0.5 text-xs break-words text-muted-foreground">{confirmed}</p>
        {/* Abaixo de lg: pagamento e situação aparecem aqui, porque as colunas só existem a partir dele. */}
        {reversed ? (
          <p className="mt-0.5 text-xs text-muted-foreground lg:hidden">Os valores desta leva não valem mais.</p>
        ) : (
          <>
            <p className="mt-0.5 text-xs text-muted-foreground lg:hidden">
              <span>No jogo: </span>
              {inGame}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground lg:hidden">
              <span>Na carteira: </span>
              {inWallet}
            </p>
          </>
        )}
        <div className="mt-2 lg:hidden">
          <SituationPill item={item} />
        </div>
      </TableCell>
      <TableCell className="hidden text-right md:table-cell">{total}</TableCell>
      <TableCell className="hidden text-sm lg:table-cell">{inGame}</TableCell>
      <TableCell className="hidden text-sm lg:table-cell">{inWallet}</TableCell>
      <TableCell className="hidden lg:table-cell">
        <SituationPill item={item} />
      </TableCell>
      <TableCell className="text-right max-md:block max-md:w-full max-md:pt-0 max-md:text-left">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="press max-sm:min-h-11 md:h-8"
          aria-label={`Ver quem recebeu na leva ${item.number} de ${item.eventName}`}
          onClick={(event) => onOpen(item.eventId, item.id, event.currentTarget)}
        >
          Ver quem recebeu
        </Button>
      </TableCell>
    </TableRow>
  );
}

/** "2 pessoas · 1.200.000"; a prata é o componente de valor, com moeda. */
function PaidPart({ people, silver }: { people: number; silver: string }) {
  return (
    <span className="whitespace-nowrap">
      <span className="num">{people === 1 ? "1 pessoa" : `${people} pessoas`}</span> · <Amount currency="silver" value={BigInt(silver)} className="text-foreground" />
    </span>
  );
}

/** Situação com ícone e texto, nunca só cor. Estornada ganha de pago desfeito (um balde só). */
function SituationPill({ item }: { item: LootSplitBoardItemDto }) {
  if (item.situation === "reversed")
    return (
      <Pill tone="destructive" icon={<RotateCcw aria-hidden />}>
        Estornada
      </Pill>
    );
  if (item.situation === "paid_undone")
    return (
      <Pill tone="neutral" icon={<Undo2 aria-hidden />}>
        {item.paidUndoneCount === 1 ? "1 pago no jogo desfeito" : `${item.paidUndoneCount} pagos no jogo desfeitos`}
      </Pill>
    );
  return (
    <Pill tone="success" icon={<Check aria-hidden />}>
      Confirmada
    </Pill>
  );
}
