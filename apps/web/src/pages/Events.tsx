import { CalendarRange, CircleDot, DoorOpen, Ticket } from "lucide-react";
import { useCallback } from "react";
import * as api from "@/api/events";
import { usePoll } from "@/api/use-poll";
import { useEventActions } from "@/api/use-event-actions";
import { EventArchivedNote, EventCancelledNote, EventMeta, EventStatusPill, Freshness } from "@/components/events";
import { EventRow } from "@/components/event-row";
import { EmptyState, PageHeader, Panel, StatCard } from "@/components/display";
import { useWallet } from "@/api/WalletProvider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { groupEvents, type EventBoard } from "@/lib/events";

/**
 * Eventos vistos pelo membro (TASK-023, AC#1): o que dá pra entrar agora, em que role estou e
 * quantas vagas sobraram. A tela se atualiza por polling (AC#4) e toda ação recarrega na hora.
 */
export function Events() {
  const load = useCallback(() => api.fetchEventBoard(), []);
  const { data, error, updatedAt, loading, refresh } = usePoll<EventBoard>(load, "Erro ao carregar os eventos");
  const { busy, join, leave } = useEventActions(refresh);
  // A Buffunfa da carteira vem do provider que o chip do header já usa (F6-31): a tela de eventos
  // precisa dela para dizer, **antes** do clique, se a entrada cabe no saldo. Um saque a mais não é.
  const wallet = useWallet();
  const buffunfa = wallet.balances?.buffunfa ?? null;

  const board = data ?? { events: [], occupancy: [], mySignups: [] };
  const groups = groupEvents(board.events);
  const mine = board.mySignups.filter((s) => s.status !== "cancelled");

  return (
    <>
      <PageHeader
        title="Eventos"
        description="Escolha uma role e garanta sua vaga. Role lotada entra na lista de espera e sobe sozinha quando alguém sai."
        action={<Freshness updatedAt={updatedAt} error={error} />}
      />

      {error && !data && (
        <div role="alert" className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm">
          {error}
          <Button variant="outline" className="mt-3 block" onClick={refresh}>
            Tentar de novo
          </Button>
        </div>
      )}

      {loading && <Skeleton className="h-40 w-full" aria-label="Carregando eventos…" />}

      {data && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label="Inscrições abertas"
              icon={<DoorOpen />}
              emphasis
              value={<span className="num">{groups.open.length}</span>}
              hint={groups.open.length > 0 ? "entre antes de lotar" : "nenhuma agora"}
            />
            <StatCard label="Minhas inscrições" icon={<Ticket />} value={<span className="num">{mine.length}</span>} hint="eventos em que você está" />
            <StatCard label="Acontecendo agora" icon={<CircleDot />} value={<span className="num">{groups.running.length}</span>} hint="já começaram" />
            <StatCard label="Em breve" icon={<CalendarRange />} value={<span className="num">{groups.upcoming.length}</span>} hint="ainda sem inscrição" />
          </div>

          <div className="space-y-4">
            {groups.running.length > 0 && (
              <Panel title="Acontecendo agora" titleId="events-running">
                <ul className="divide-y">
                  {groups.running.map((event) => (
                    <EventRow key={event.id} event={event} board={board} busy={busy} buffunfa={buffunfa} onJoin={join} onLeave={leave} />
                  ))}
                </ul>
              </Panel>
            )}

            <Panel title="Inscrições abertas" titleId="events-open">
              {groups.open.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<DoorOpen />}
                    title="Nenhum evento com inscrição aberta."
                    description="Quando um caller abrir as inscrições, o evento aparece aqui e no canal de eventos do Discord."
                  />
                </div>
              ) : (
                <ul className="divide-y">
                  {groups.open.map((event) => (
                    <EventRow key={event.id} event={event} board={board} busy={busy} buffunfa={buffunfa} onJoin={join} onLeave={leave} />
                  ))}
                </ul>
              )}
            </Panel>

            {groups.upcoming.length > 0 && (
              <Panel title="Em breve" titleId="events-upcoming">
                <ul className="divide-y">
                  {groups.upcoming.map((event) => (
                    <EventRow key={event.id} event={event} board={board} busy={busy} buffunfa={buffunfa} onJoin={join} onLeave={leave} />
                  ))}
                </ul>
              </Panel>
            )}

            {groups.done.length > 0 && (
              <Panel title="Encerrados, cancelados e arquivados" titleId="events-done">
                <ul className="divide-y">
                  {groups.done.slice(0, 5).map((event) => (
                    <li key={event.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{event.name}</p>
                          <EventMeta event={event} />
                        </div>
                        <EventStatusPill status={event.status} />
                      </div>
                      {/* AC#4: quem estava inscrito descobre aqui que o evento caiu, e por quê. */}
                      <EventCancelledNote event={event} className="mt-2" />
                      <EventArchivedNote event={event} className="mt-2" />
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </div>
        </>
      )}
    </>
  );
}
