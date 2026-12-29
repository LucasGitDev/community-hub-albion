import { asSubject, EVENT_PAGE_NOT_FOUND, formatAmount, NO_ENTRY_FEE, type EventDto, type EventPageDto, type EventSignupListItemDto } from "@albion-hub/shared";
import { ArrowLeft, CalendarClock, Copy, ExternalLink, LogOut, Ticket } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import * as api from "@/api/events";
import { HttpError } from "@/api/http";
import { useEventActions } from "@/api/use-event-actions";
import { usePoll } from "@/api/use-poll";
import { useWallet } from "@/api/WalletProvider";
import { useCurrentUser } from "@/auth/AuthProvider";
import { EmptyState, Panel, Pill } from "@/components/display";
import { EntryFeePill, EventArchivedNote, EventCancelledNote, EventCode, EventStatusPill, Freshness } from "@/components/events";
import { MissingBuffunfa, RoleGuide } from "@/components/event-row";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import { canJoinEvent, eventPagePath, missingBuffunfaFor, mySignupFor, mySignupLabel, nickOf, relativeStart, roleViews, type RoleView } from "@/lib/events";
import { cn } from "@/lib/utils";

/** O que a API devolve: a página, ou "não existe / sem acesso" (a mesma resposta para os dois). */
type PageLoad = { found: true; page: EventPageDto } | { found: false };

/** Toque de 44px no celular (o padrão do repositório: `h-11 sm:h-8`); no computador o controle segue compacto. */
const TOUCH = "h-11 sm:h-8";
/** Mesmo toque para textos clicáveis (voltar, resumo do guia): a área de toque é o que tem 44px. */
const TOUCH_TEXT = "min-h-11 sm:min-h-0";

/** Para de consultar quando a página já disse que não existe: não há o que atualizar. Fora da tela, sem estado. */
const isFinal = (load: PageLoad) => !load.found;

/**
 * Página própria de um evento (TASK-110). A ordem do DOM é a ordem no celular: título, "Minha situação",
 * "Roles" e "Quando e quem". No computador a grade põe "Roles" do lado. As ações (entrar, trocar, sair)
 * e as recusas são as da lista, pelo mesmo hook.
 */
export function EventPage() {
  const { id = "" } = useParams();
  // `key` por evento: trocar de endereço não reaproveita o resultado do anterior (nem um 404 velho).
  return <EventPageView key={id} id={id} />;
}

function EventPageView({ id }: { id: string }) {
  const load = useCallback(
    (): Promise<PageLoad> =>
      api.fetchEventPage(id).then(
        (page): PageLoad => ({ found: true, page }),
        (e: unknown): PageLoad => {
          if (e instanceof HttpError && e.status === 404) return { found: false };
          throw e;
        },
      ),
    [id],
  );
  const { data, error, updatedAt, loading, refresh } = usePoll<PageLoad>(load, "Erro ao carregar o evento", { done: isFinal });
  const { busy, join, leave } = useEventActions(refresh);
  const wallet = useWallet();
  const buffunfa = wallet.balances?.buffunfa ?? null;
  const { ability } = useCurrentUser();

  if (data && !data.found) return <NotFound />;

  return (
    <>
      <Link
        to="/eventos"
        className={cn("mb-3 inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none", TOUCH_TEXT)}
      >
        <ArrowLeft className="size-4" aria-hidden />
        Eventos
      </Link>

      {error && !data && (
        <div role="alert" className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm">
          {error}
          <Button variant="outline" className="mt-3 block h-11 sm:h-8" onClick={refresh}>
            Tentar de novo
          </Button>
        </div>
      )}

      {loading && (
        <div role="status">
          <Skeleton className="h-64 w-full" />
          <span className="sr-only">Carregando evento…</span>
        </div>
      )}

      {data?.found && (
        <EventView
          page={data.page}
          buffunfa={buffunfa}
          busy={busy}
          canManage={ability.can("update", asSubject("Event", { ownerId: data.page.event.ownerUserId }))}
          updatedAt={updatedAt}
          error={error}
          onJoin={join}
          onLeave={leave}
        />
      )}
    </>
  );
}

function EventView({
  page,
  buffunfa,
  busy,
  canManage,
  updatedAt,
  error,
  onJoin,
  onLeave,
}: {
  page: EventPageDto;
  buffunfa: bigint | null;
  busy: string | null;
  canManage: boolean;
  updatedAt: number | null;
  error: string | null;
  onJoin: (event: EventDto, role: RoleView) => void;
  onLeave: (event: EventDto) => void;
}) {
  const { event, occupancy, mySignups, signups, members } = page;
  const signup = mySignupFor(event.id, mySignups);
  const roles = roleViews(event, occupancy, signup);
  const label = mySignupLabel(signup);
  const open = canJoinEvent(event);
  const entryFee = BigInt(event.entryFee);
  const missing = missingBuffunfaFor(event, signup, buffunfa);
  const showPrize = event.status !== "cancelled";

  return (
    <>
      <header className="mb-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-x-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <EventCode code={event.code} className="text-sm text-muted-foreground" />
            <EventStatusPill status={event.status} />
            <EntryFeePill entryFee={entryFee} />
          </div>
          <h1 className="mt-1 text-2xl font-semibold break-words">{event.name}</h1>
          {/* O início fica logo abaixo do título, em qualquer largura: é o que a pessoa procura antes de tudo. */}
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <CalendarClock className="size-3.5" aria-hidden />
            {event.startsAt ? (
              <>
                <span className="num text-foreground">{formatDateTime(event.startsAt)}</span>
                <span>· {relativeStart(event.startsAt, updatedAt ?? 0)}</span>
                <span className="text-xs">(horário de Brasília)</span>
              </>
            ) : (
              <span>Sem horário marcado</span>
            )}
          </p>
          {event.description && <p className="mt-2 max-w-prose text-sm text-muted-foreground">{event.description}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Freshness updatedAt={updatedAt} error={error} />
          <CopyLink eventId={event.id} />
          {canManage && (
            <Button asChild variant="outline" size="sm" className={TOUCH}>
              <Link to="/staff/eventos">
                <ExternalLink />
                Abrir na Central
              </Link>
            </Button>
          )}
        </div>
      </header>

      <EventCancelledNote event={event} className="mb-4" />
      <EventArchivedNote event={event} className="mb-4" />

      {/* Ordem do DOM = ordem no celular. No computador: "Minha situação" e "Quando e quem" à esquerda, "Roles" à direita. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Minha situação" titleId="event-mine" className="lg:col-start-1 lg:row-start-1">
          <div className="space-y-3 p-4">
            {signup && label ? (
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone="info" icon={<Ticket aria-hidden />}>
                  {label}
                </Pill>
                {open && (
                  <Button variant="ghost" size="sm" className={TOUCH} disabled={busy === `${event.id}:leave`} onClick={() => onLeave(event)}>
                    <LogOut />
                    Sair do evento
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{open ? "Você ainda não entrou. Escolha uma role ao lado." : "Você não está inscrito neste evento."}</p>
            )}
            {missing !== null && <MissingBuffunfa missing={missing} buffunfa={buffunfa} />}
          </div>
        </Panel>

        <Panel title="Roles" titleId="event-roles" className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <ul className="divide-y">
            {roles.map((role) => {
              const confirmed = signups.filter((s) => s.slotId === role.slotId && s.status === "confirmed");
              const waiting = signups.filter((s) => s.slotId === role.slotId && s.status === "waitlist").sort((a, b) => a.position - b.position);
              return (
                <li key={role.slotId} className="space-y-2 px-4 py-(--row-py)">
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0">
                      <p className="font-medium">{role.name}</p>
                      <p className="num text-xs text-muted-foreground">
                        {role.confirmed}/{role.slots} vagas
                        {role.waitlist > 0 && ` · ${role.waitlist} na espera`}
                        {showPrize && role.buffunfaValue > NO_ENTRY_FEE && ` · prêmio ${formatAmount(role.buffunfaValue, "buffunfa")}`}
                        {open && !signup && entryFee > NO_ENTRY_FEE && ` · taxa ${formatAmount(entryFee, "buffunfa")}`}
                      </p>
                    </div>
                    {open && (
                      <RoleAction
                        role={role}
                        busy={busy === `${event.id}:${role.slotId}`}
                        blocked={missing !== null}
                        onClick={() => onJoin(event, role)}
                      />
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{confirmed.length === 0 ? "Ninguém confirmado ainda." : names(confirmed, members)}</p>
                  {waiting.length > 0 && <p className="text-xs text-muted-foreground">Espera: {waiting.map((s, i) => `${i + 1}. ${nickOf(s.userId, members)}`).join(" · ")}</p>}
                </li>
              );
            })}
            {roles.length === 0 && <li className="px-4 py-3 text-sm text-muted-foreground">Esse evento não tem nenhuma role configurada.</li>}
          </ul>
          <div className="px-4 pb-4">
            <RoleGuide roles={roles} summaryClassName={TOUCH_TEXT} />
          </div>
        </Panel>

        <Panel title="Quando e quem" titleId="event-when" className="lg:col-start-1 lg:row-start-2">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-sm">
            <Fact term="Dono">
              <span className="font-medium">{event.ownerNick ?? "—"}</span>
            </Fact>
            <Fact term="Template">{event.templateName ?? "Template removido"}</Fact>
            <Fact term="Taxa de entrada">{entryFee > NO_ENTRY_FEE ? formatAmount(entryFee, "buffunfa") : "Grátis"}</Fact>
          </dl>
        </Panel>
      </div>
    </>
  );
}

/**
 * Ação de uma role na página. Não repete nome nem vagas (já estão na linha ao lado): diz o que o clique faz.
 * Na role em que a pessoa está, uma pílula em vez de botão apagado. Nome acessível: "Entrar em Healer".
 */
function RoleAction({ role, busy, blocked, onClick }: { role: RoleView; busy: boolean; blocked: boolean; onClick: () => void }) {
  if (role.mine === "confirmed") return <Pill tone="info">Sua role</Pill>;
  if (role.mine === "waitlist") return <Pill tone="info">Espera {role.myPosition}º</Pill>;
  const verb = role.full ? "Entrar na espera" : "Entrar";
  return (
    <Button
      variant={role.full ? "outline" : "default"}
      size="sm"
      className={cn(TOUCH, "min-w-28")}
      disabled={busy || blocked}
      aria-label={`${verb} em ${role.name}`}
      title={blocked ? "Falta Buffunfa para a entrada deste evento" : undefined}
      onClick={onClick}
    >
      {verb}
    </Button>
  );
}

/** Quem está confirmado numa role, pelo nick. A lista de inscritos já vem filtrada pela regra de visibilidade da API. */
function names(list: readonly EventSignupListItemDto[], members: EventPageDto["members"]): string {
  return list.map((s) => nickOf(s.userId, members)).join(", ");
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{term}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

/** Copia o endereço da página. A cópia reusa o utilitário da inscrição de acesso (TASK-119). */
function CopyLink({ eventId }: { eventId: string }) {
  async function copy() {
    const result = await copyText(`${window.location.origin}${eventPagePath(eventId)}`);
    if (result === "failed") toast.error("Não consegui copiar o link. Tente de novo.");
    else toast.success("Link copiado");
  }
  return (
    <Button variant="outline" size="sm" className={TOUCH} onClick={() => void copy()}>
      <Copy />
      Copiar link
    </Button>
  );
}

function NotFound() {
  return (
    <div className="space-y-4">
      <Link to="/eventos" className={cn("inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none", TOUCH_TEXT)}>
        <ArrowLeft className="size-4" aria-hidden />
        Eventos
      </Link>
      <EmptyState
        icon={<Ticket />}
        title={EVENT_PAGE_NOT_FOUND}
        description="Confira o endereço ou procure o evento na lista."
        action={
          <Button asChild variant="outline" className={TOUCH}>
            <Link to="/eventos">Ver os eventos</Link>
          </Button>
        }
      />
    </div>
  );
}
