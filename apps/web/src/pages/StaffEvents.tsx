import {
  canManageAnyEvent,
  entryFeeLabel,
  entryFeeSchema,
  eventCreateSchema,
  eventSummonSummary,
  EVENT_CANCEL_REASON_MAX,
  EVENT_TEMPLATE_NAME_MAX,
  firstIssue,
  type EventDto,
  type EventMemberDto,
  type EventSignupDto,
  type EventSignupListItemDto,
  type EventStatus,
  type EventTemplateDto,
  type EventTransition,
} from "@albion-hub/shared";
import { Archive, CalendarClock, CalendarPlus, CalendarSearch, CircleDot, Coins, Crown, DoorOpen, Flag, ListOrdered, Lock, Megaphone, Play, Users, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { usePoll } from "@/api/use-poll";
import { EventCode, EntryFeePill, EventArchivedNote, EventCancelledNote, EventMeta, EventStatusPill, FillMeter, Freshness, eventStatusText } from "@/components/events";
import { RolePrizeEditor } from "@/components/EventBuffunfa";
import { AddRoleButton, AddRoleDialog, RemoveRoleDialog, RenameRoleDialog, RoleActionsMenu } from "@/components/role-edit";
import { InviteCopyBar, InviteCopyButton, InviteCopyProvider, InviteCopyStatus, NickCopy, NoNickNote } from "@/components/invite-copy";
import { DraftBlocksArchiveNote, EventSettlement } from "@/components/EventSettlement";
import {
  AddSignupButton,
  AddSignupDialog,
  RunningConfirmDialog,
  RunningSignupRow,
  SECTION_FOCUS,
  sectionId,
  toastFailure,
  useRunningActions,
  type ConfirmTarget,
  type RunningRosterControls,
} from "@/components/running-signups";
import { ReopenEventDialog, ScheduleEventDialog } from "@/components/event-schedule-dialogs";
import { RoleSlotsEditor } from "@/components/role-slots-editor";
import { NO_PARTIAL, type PartialFields, focusPartial, readPartial, ScheduleFields } from "@/components/schedule-fields";
import { RoleTargetButton } from "@/components/role-target-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canSettle, showsSettlement, toSettle } from "@/lib/settlement";
import { EmptyState, PageHeader, Panel, Pill, StatCard } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentUser } from "@/auth/AuthProvider";
import {
  availableTransitions,
  canEditRoleSlots,
  canEditSchedule,
  canManageRoster,
  canReopenEvent,
  canSummonAbsentees,
  canEditRolePrize,
  canSetEntryFee,
  canTransferOwner,
  eventFill,
  groupEvents,
  gameNickOf,
  nickOf,
  roleViews,
  type EventBoard,
  type RoleView,
} from "@/lib/events";
import { canEditRunningRoster, hasFee, needsConfirmation, waitlistBand } from "@/lib/running-roster";
import { fetchEventTemplates } from "@/templates/api";
import { brasiliaInputToIso, scheduleOrderError, type ScheduleDraft } from "@/lib/schedule";
import { cn } from "@/lib/utils";

/** Rótulo e ícone de cada ação de estado, na ordem em que o caller usa (Q26). */
const TRANSITION_META: Record<EventTransition, { label: string; icon: typeof Play; variant: "default" | "outline" | "destructive" }> = {
  open: { label: "Abrir inscrições", icon: DoorOpen, variant: "default" },
  close: { label: "Fechar inscrições", icon: Lock, variant: "outline" },
  start: { label: "Iniciar evento", icon: Play, variant: "default" },
  finish: { label: "Finalizar evento", icon: Flag, variant: "default" },
  cancel: { label: "Cancelar evento", icon: X, variant: "destructive" },
  archive: { label: "Arquivar evento", icon: Archive, variant: "outline" },
};

/**
 * Central de eventos do caller e da staff (TASK-023, AC#2/AC#3): cria a partir de template (Q9),
 * conduz a máquina de estados (Q26) e organiza a lista de inscritos por role (Q27). Só aparece o que
 * o papel pode fazer naquele evento e naquele estado; a API continua sendo a autoridade.
 */
export function StaffEvents() {
  const { user, ability } = useCurrentUser();
  // Criar evento é `create Event` (AC7, TASK-052.03): quem só divide chega à Central e não vê o botão.
  const canCreate = ability.can("create", "Event");
  const load = useCallback(() => api.fetchEventBoard(), []);
  const { data, error, updatedAt, loading, refresh } = usePoll<EventBoard>(load, "Erro ao carregar os eventos");
  // `?evento=<id>` abre o evento pedido (link do extrato da guilda e do Acerto, TASK-099). Sem a param, nada muda.
  const [searchParams] = useSearchParams();
  const pedidoUrl = searchParams.get("evento");
  const [selectedId, setSelectedId] = useState<string | null>(pedidoUrl);
  // Mudança da param com a tela aberta: ajusta o estado durante o render (sem effect e sem render extra).
  const [pedidoVisto, setPedidoVisto] = useState(pedidoUrl);
  if (pedidoUrl !== pedidoVisto) {
    setPedidoVisto(pedidoUrl);
    if (pedidoUrl) setSelectedId(pedidoUrl);
  }
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<EventDto | null>(null);
  const [archiving, setArchiving] = useState<EventDto | null>(null);
  const [busy, setBusy] = useState(false);

  const board = data ?? { events: [], occupancy: [], mySignups: [] };
  const groups = groupEvents(board.events);
  const live = [...groups.running, ...groups.open, ...groups.upcoming];
  const mine = board.events.filter((e) => e.ownerUserId === user.id && !["cancelled", "archived"].includes(e.status));
  /**
   * Fila do acerto (AC#1): o evento finalizado **é** pendência, não histórico, e antes desta task ele
   * sumia da conta de "meus eventos" no instante em que o caller terminava o jogo — justo quando a
   * prata ainda não tinha sido dividida. Some daqui quando arquiva, que é o fim de fato (Q26).
   */
  const settling = toSettle(board.events, ability);
  const settlingIds = new Set(settling.map((e) => e.id));
  // Sem escolha ainda, o acerto pendente ganha do evento vivo: é a única coisa aqui com prazo e prata parada.
  // Evento pedido pela URL que não está na lista: não se abre outro no lugar em silêncio (TASK-099).
  const pedidoFora = !!data && !!pedidoUrl && selectedId === pedidoUrl && !board.events.some((e) => e.id === pedidoUrl);
  const selected = pedidoFora
    ? null
    : (board.events.find((e) => e.id === selectedId) ?? settling.find((e) => e.ownerUserId === user.id) ?? live.find((e) => e.ownerUserId === user.id) ?? live[0] ?? board.events[0] ?? null);

  async function transition(event: EventDto, action: EventTransition, reason?: string) {
    setBusy(true);
    try {
      const updated = await api.transitionEvent(event.id, action, reason);
      toast.success(`${event.name}: ${eventStatusText(updated.status).toLowerCase()}`, {
        description:
          action === "open"
            ? "O embed foi publicado no canal de eventos."
            : action === "cancel"
              ? "As inscrições foram canceladas e o aviso foi para o canal de eventos."
              : action === "archive"
                ? "Os dados, a taxa e os splits deste evento não mudam mais."
                : undefined,
      });
      setCancelling(null);
      setArchiving(null);
      refresh();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível mudar o estado do evento."));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Central de eventos"
        description="Crie o evento a partir de um template, abra as inscrições e organize quem joga em cada role."
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Freshness updatedAt={updatedAt} error={error} />
            {canCreate && (
              <Button onClick={() => setCreating(true)}>
                <CalendarPlus />
                Criar evento
              </Button>
            )}
          </div>
        }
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
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard label="Inscrições abertas" icon={<DoorOpen />} emphasis value={<span className="num">{groups.open.length}</span>} hint="aceitando gente agora" />
            <StatCard label="Acontecendo agora" icon={<CircleDot />} value={<span className="num">{groups.running.length}</span>} hint="já iniciados" />
            <StatCard label="Aguardando início" icon={<Lock />} value={<span className="num">{groups.upcoming.length}</span>} hint="rascunho ou lista fechada" />
            <StatCard label="Meus eventos" icon={<Crown />} value={<span className="num">{mine.length}</span>} hint="você é o caller" />
            <StatCard
              label="A acertar"
              icon={<Coins />}
              value={<span className="num">{settling.length}</span>}
              hint={settling.length === 0 ? "nenhuma prata em aberto" : "finalizados sem a conta fechada"}
            />
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-[22rem_1fr]">
            <Panel title="Eventos" titleId="staff-events-list">
              {board.events.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<CalendarPlus />}
                    title="Nenhum evento ainda."
                    description="Crie o primeiro a partir de um template: as roles e vagas já vêm prontas."
                    action={
                      canCreate ? (
                        <Button onClick={() => setCreating(true)}>
                          <CalendarPlus />
                          Criar evento
                        </Button>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div className="max-h-[32rem] overflow-y-auto">
                  {/* A acertar vem primeiro e separado: é dívida em aberto, não histórico (AC#1). */}
                  {settling.length > 0 && (
                    <>
                      <h3 className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-card px-4 py-2 text-xs font-semibold">
                        <span className="flex items-center gap-1.5">
                          <Coins className="size-3.5" aria-hidden />A acertar
                        </span>
                        <span className="num">{settling.length}</span>
                      </h3>
                      <ul className="divide-y border-b">
                        {settling.map((event) => (
                          <EventListItem
                            key={event.id}
                            event={event}
                            board={board}
                            selected={selected?.id === event.id}
                            userId={user.id}
                            onSelect={() => setSelectedId(event.id)}
                          />
                        ))}
                      </ul>
                    </>
                  )}
                  <ul className="divide-y">
                    {board.events
                      .filter((event) => !settlingIds.has(event.id))
                      .map((event) => (
                        <EventListItem
                          key={event.id}
                          event={event}
                          board={board}
                          selected={selected?.id === event.id}
                          userId={user.id}
                          onSelect={() => setSelectedId(event.id)}
                        />
                      ))}
                  </ul>
                </div>
              )}
            </Panel>

            {pedidoFora ? (
              <Panel title="Evento não encontrado" titleId="staff-events-detail">
                <div className="p-4">
                  <EmptyState
                    icon={<CalendarSearch />}
                    title="Este evento não está na lista."
                    description="Ele pode estar arquivado ou ser antigo demais para aparecer aqui. Escolha outro evento na lista ao lado."
                  />
                </div>
              </Panel>
            ) : selected ? (
              <EventDetail
                key={selected.id}
                event={selected}
                board={board}
                busy={busy}
                onTransition={(action) => {
                  if (action === "cancel") setCancelling(selected);
                  else if (action === "archive") setArchiving(selected);
                  else void transition(selected, action);
                }}
                onChanged={refresh}
              />
            ) : (
              <Panel title="Detalhes" titleId="staff-events-detail">
                <div className="p-4">
                  <EmptyState icon={<Users />} title="Escolha um evento na lista." description="A lista de inscritos e as ações aparecem aqui." />
                </div>
              </Panel>
            )}
          </div>
        </>
      )}

      {creating && (
        <CreateEventDialog
          onClose={() => setCreating(false)}
          onCreated={(event) => {
            setCreating(false);
            setSelectedId(event.id);
            refresh();
          }}
        />
      )}

      {cancelling && (
        <CancelEventDialog event={cancelling} busy={busy} onClose={() => setCancelling(null)} onConfirm={(reason) => void transition(cancelling, "cancel", reason)} />
      )}

      {archiving && <ArchiveEventDialog event={archiving} busy={busy} onClose={() => setArchiving(null)} onConfirm={() => void transition(archiving, "archive")} />}
    </>
  );
}

/** Linha da lista de eventos: nome, ocupação, código e o que ele é agora. */
function EventListItem({
  event,
  board,
  selected,
  userId,
  onSelect,
}: {
  event: EventDto;
  board: EventBoard;
  selected: boolean;
  userId: string;
  onSelect: () => void;
}) {
  const fill = eventFill(roleViews(event, board.occupancy, null));
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected}
        className={cn("press w-full px-4 py-3 text-left transition-colors hover:bg-accent/60", selected && "bg-accent")}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-medium">{event.name}</span>
          <span className="num shrink-0 text-sm text-muted-foreground">
            {fill.confirmed}/{fill.total}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <EventCode code={event.code} className="text-sm text-muted-foreground" />
          <EventStatusPill status={event.status} />
          {event.ownerUserId === userId && (
            <Pill tone="neutral" icon={<Crown aria-hidden />}>
              seu
            </Pill>
          )}
        </div>
      </button>
    </li>
  );
}

/** Evento selecionado: ações de estado permitidas agora e a lista de inscritos por role. */
function EventDetail({
  event,
  board,
  busy,
  onTransition,
  onChanged,
}: {
  event: EventDto;
  board: EventBoard;
  busy: boolean;
  onTransition: (action: EventTransition) => void;
  onChanged: () => void;
}) {
  const { ability } = useCurrentUser();
  const load = useCallback(() => api.fetchEventRoster(event.id), [event.id]);
  const roster = usePoll<{ signups: EventSignupListItemDto[]; members: EventMemberDto[] }>(load, "Erro ao carregar os inscritos");
  const actions = availableTransitions(event, ability);
  const roles = roleViews(event, board.occupancy, null);
  const fill = eventFill(roles);
  const canMove = canManageRoster(event, ability);
  const canTransfer = canTransferOwner(event, ability);
  /** Só quem responde pela distribuição vê o acerto: `distribute` no evento, nunca `read` (AC#12). */
  const settlement = showsSettlement(event) && canSettle(event, ability);
  // Finalizado abre direto no acerto: quem vem parar aqui acabou de terminar o jogo e tem prata para dividir.
  const [tab, setTab] = useState(event.status === "finished" ? "settlement" : "roster");
  const [hasDraft, setHasDraft] = useState(false);
  const onDraftChange = useCallback((draft: boolean) => setHasDraft(draft), []);
  /** Chamado de quem não entrou na call (TASK-087, AC#4). */
  const canSummon = canSummonAbsentees(event, ability);
  const [summoning, setSummoning] = useState(false);
  /** Diálogos de horário e de reabertura (TASK-094). */
  const [scheduling, setScheduling] = useState(false);
  const [reopening, setReopening] = useState(false);
  const canChangeSchedule = canEditSchedule(event, ability);
  const canReopen = canReopenEvent(event, ability);
  /** Prêmio por role antes de finalizar; finalizado já edita no acerto, então não aparece aqui duas vezes (TASK-090). */
  const prizeEditable = canEditRolePrize(event, ability) && event.status !== "finished";

  /**
   * Com o evento em andamento, quem edita a lista ganha menu por pessoa, "Dar vaga" na espera e a adição
   * (TASK-093). Quem só lê, ou o evento em outro estado, fica com a lista de sempre, sem nenhuma ação.
   */
  const runningEditable = canEditRunningRoster(event, ability);
  const fee = BigInt(event.entryFee);
  const members = roster.data?.members ?? [];
  /**
   * Gravação na lista em andamento recarrega a lista **e** a contagem da tela (board): sem a contagem,
   * "1/2" e "lotada" ficam velhos até o próximo ciclo do poll.
   */
  const refreshAll = () => {
    roster.refresh();
    onChanged();
  };
  const runner = useRunningActions({ event, members, dataKey: roster.data, refresh: refreshAll });
  /** Ação que precisa de confirmação: cobrar taxa no aceite, ou tirar alguém (sempre). */
  const [confirming, setConfirming] = useState<ConfirmTarget | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingRole, setAddingRole] = useState(false);
  const active = (roster.data?.signups ?? []).filter((s) => s.status !== "cancelled");
  /** Quem o diálogo aberto está mexendo, agora, na lista nova. Sumiu ou já mudou de situação: `gone`. */
  const confirmNow = confirming ? roster.data?.signups.find((s) => s.id === confirming.signup.id) : undefined;
  const confirmGone = confirming
    ? confirming.kind === "accept"
      ? confirmNow?.status !== "waitlist"
      : confirmNow === undefined || confirmNow.status === "cancelled"
    : false;

  const runningControls: RunningRosterControls | undefined = runningEditable
    ? {
        busy: runner.busy,
        canTransfer,
        hasFee: hasFee(fee),
        onChange: (signup, target) => void runner.change(signup, target).then(toastFailure),
        onAccept: (signup, target) => {
          if (needsConfirmation("accept", signup.chargeOnAccept === true)) {
            setConfirmError(null);
            setConfirming({ kind: "accept", signup, target });
          } else void runner.accept(signup, target).then(toastFailure);
        },
        onRemove: (signup) => {
          setConfirmError(null);
          setConfirming({ kind: "remove", signup });
        },
      }
    : undefined;

  /** Erro fica no diálogo, que continua aberto; sucesso fecha. A lista já foi recarregada por trás. */
  async function confirmPending() {
    if (!confirming) return;
    const pending = confirming;
    setConfirmError(null);
    const outcome = pending.kind === "accept" ? await runner.accept(pending.signup, pending.target) : await runner.remove(pending.signup);
    if (outcome.ok) setConfirming(null);
    else if (outcome.message) setConfirmError(outcome.message);
  }

  function closeConfirm() {
    setConfirming(null);
    setConfirmError(null);
  }

  /**
   * O botão fica travado enquanto o chamado corre: mandar privado para a lista inteira leva segundos,
   * e clicar de novo no meio é exatamente o privado repetido que o intervalo de 5 minutos evita.
   */
  async function summon() {
    setSummoning(true);
    try {
      toast.success(eventSummonSummary(await api.summonEventAbsentees(event.id)));
    } catch (e) {
      toast.error(errorText(e, "Não foi possível chamar quem falta."));
    } finally {
      setSummoning(false);
    }
  }

  async function move(signup: EventSignupDto, target: { target: "waitlist" } | { target: "role"; slotId: string }, what: string) {
    try {
      await api.moveEventSignup(event.id, signup.userId, target);
      toast.success(`${nickOf(signup.userId, roster.data?.members ?? [])} foi para ${what}`);
      refreshAll();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível mover o inscrito."));
      refreshAll();
    }
  }

  async function transferOwner(signup: EventSignupDto) {
    try {
      await api.transferEventOwner(event.id, signup.userId);
      toast.success(`${nickOf(signup.userId, roster.data?.members ?? [])} agora é o caller do evento`);
      refreshAll();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível transferir o evento."));
      refreshAll();
    }
  }

  /** Quem tem nick aprovado e dá para chamar com /invite; cancelado e arquivado não montam grupo. */
  const invitable = event.status === "cancelled" || event.status === "archived" ? 0 : active.filter((s) => gameNickOf(s.userId, members)).length;

  const rosterPanel = (
    <InviteCopyProvider eventId={event.id}>
      <InviteCopyStatus />
      {roster.loading && (
        <div className="p-4">
          <Skeleton className="h-24 w-full" aria-label="Carregando inscritos…" />
        </div>
      )}
      {roster.error && !roster.data && (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {roster.error}
        </p>
      )}

      {roster.data && (
        <div className="divide-y">
          {prizeEditable && (
            <div className="px-4 py-3">
              <RolePrizeEditor event={event} onChanged={refreshAll} />
            </div>
          )}
          {runningControls && (
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <h3 className="text-sm font-medium">Inscritos</h3>
              <AddSignupButton onClick={() => setAdding(true)} />
            </div>
          )}
          {invitable > 0 && <InviteCopyBar total={invitable} />}
          {roles.map((role) => (
            <RoleRoster
              key={role.slotId}
              role={role}
              roles={roles}
              signups={active.filter((s) => s.slotId === role.slotId)}
              members={roster.data!.members}
              ownerUserId={event.ownerUserId}
              canMove={canMove}
              canTransfer={canTransfer}
              onMove={move}
              onTransfer={transferOwner}
              slotsEditable={canEditRoleSlots(event, ability)}
              eventId={event.id}
              eventStatus={event.status}
              onSlotsSaved={refreshAll}
              running={runningControls}
            />
          ))}
          {roles.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">Este evento ainda não tem roles.</p>}
          {canEditRoleSlots(event, ability) && <AddRoleButton onClick={() => setAddingRole(true)} />}
          {addingRole && <AddRoleDialog eventId={event.id} onClose={() => setAddingRole(false)} onChanged={refreshAll} />}
          {active.length === 0 && roles.length > 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              {event.status === "draft"
                ? "Abra as inscrições para o pessoal entrar."
                : event.status === "cancelled"
                  ? "As inscrições caíram junto com o evento."
                  : "Ninguém se inscreveu ainda."}
            </p>
          )}
        </div>
      )}
    </InviteCopyProvider>
  );

  return (
    <Panel
      title={event.name}
      titleId="staff-events-detail"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <EntryFeePill entryFee={BigInt(event.entryFee)} />
          <EventStatusPill status={event.status} />
        </div>
      }
      className="min-w-0"
    >
      <div className="space-y-4 border-b px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <EventMeta event={event} />
              {canChangeSchedule && (
                <Button id={`${event.id}-schedule`} variant="ghost" size="sm" className="-ml-2.5 h-11 px-2 text-muted-foreground sm:h-9" onClick={() => setScheduling(true)}>
                  <CalendarClock />
                  Mudar horário
                </Button>
              )}
            </div>
            {event.description && <p className="mt-1 text-sm text-muted-foreground">{event.description}</p>}
            <EventCancelledNote event={event} className="mt-2" />
            <EventArchivedNote event={event} className="mt-2" />
          </div>
          <div className="w-full sm:w-56">
            <FillMeter {...fill} />
          </div>
        </div>

        {canSetEntryFee(event, ability) && <EntryFeeEditor event={event} onChanged={onChanged} />}

        {/* AC#3: só aparece a ação que a máquina de estados permite agora e que o papel autoriza. */}
        {/* Finalizado tem uma ação só e ela é irreversível: a frase explica por que ainda não acabou. */}
        {event.status === "finished" && (
          <p className="text-sm text-muted-foreground">Evento finalizado. Quem conduz ainda acerta a taxa e os splits, e arquiva quando terminar.</p>
        )}
        {hasDraft && actions.includes("archive") && <DraftBlocksArchiveNote />}
        {actions.length > 0 || canSummon || canReopen ? (
          <div className="flex flex-wrap gap-2">
            {/* Primeiro da fila durante o evento: é a ação que o caller repete enquanto a call enche. */}
            {canSummon && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || summoning}
                title="Manda privado para cada inscrito confirmado que não está na call. Quem está na lista de espera não recebe, e ninguém é chamado duas vezes em 5 minutos."
                onClick={() => void summon()}
              >
                <Megaphone />
                {summoning ? "Chamando…" : "Chamar quem falta"}
              </Button>
            )}
            {/* Reabrir é ação do estado fechado, mas em contorno (não `default`): o único preenchido continua sendo "Iniciar". */}
            {canReopen && (
              <Button id={`${event.id}-reopen`} variant="outline" size="sm" disabled={busy} onClick={() => setReopening(true)}>
                <DoorOpen />
                Reabrir inscrições
              </Button>
            )}
            {actions.map((action) => {
              const meta = TRANSITION_META[action];
              const Icon = meta.icon;
              // AC#10: arquivar com rascunho aberto trancaria prata que ninguém mais poderia distribuir.
              const blocked = action === "archive" && hasDraft;
              return (
                <Button
                  key={action}
                  variant={meta.variant}
                  size="sm"
                  disabled={busy || blocked}
                  title={blocked ? "Confirme ou apague o loot split em rascunho antes de arquivar." : undefined}
                  onClick={() => onTransition(action)}
                >
                  <Icon />
                  {meta.label}
                </Button>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {event.status === "archived"
              ? "Evento arquivado: nada mais muda por aqui."
              : event.status === "cancelled"
                ? "Evento cancelado: não há mais ação a tomar."
                : event.status === "finished"
                  ? "Evento finalizado, mas você não conduz este evento: quem acerta a taxa e arquiva é o caller dono ou a staff."
                  : "Você não conduz este evento. Fale com o caller dono ou com a staff."}
          </p>
        )}
      </div>

      {settlement ? (
        /* Finalizado ganha abas: o roster continua ali, e o acerto é onde a prata é decidida (AC#1/AC#2). */
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList variant="line" className="mx-4 mt-3">
            <TabsTrigger value="roster">
              <Users />
              Inscritos
            </TabsTrigger>
            <TabsTrigger value="settlement">
              <Coins />
              Acerto
            </TabsTrigger>
          </TabsList>
          <TabsContent value="roster">
            {rosterPanel}
          </TabsContent>
          <TabsContent value="settlement">
            <EventSettlement event={event} onChanged={onChanged} onDraftChange={onDraftChange} />
          </TabsContent>
        </Tabs>
      ) : (
        rosterPanel
      )}

      {confirming && runningControls && (
        <RunningConfirmDialog
          pending={confirming}
          nick={nickOf(confirming.signup.userId, members)}
          fee={fee}
          busy={runner.busy(confirming.signup.userId)}
          error={confirmError}
          gone={confirmGone}
          onClose={closeConfirm}
          onConfirm={() => void confirmPending()}
        />
      )}
      {scheduling && (
        <ScheduleEventDialog
          event={event}
          onClose={() => setScheduling(false)}
          onSaved={() => {
            setScheduling(false);
            onChanged();
          }}
        />
      )}
      {reopening && (
        <ReopenEventDialog
          event={event}
          onClose={() => setReopening(false)}
          onDone={() => {
            setReopening(false);
            onChanged();
          }}
          returnFocusId={`${event.id}-reopen`}
          successFocusId={`${event.id}-schedule`}
        />
      )}
      {adding && runningControls && (
        <AddSignupDialog
          eventId={event.id}
          roles={roles}
          fee={fee}
          busy={runner.busy("add")}
          isListed={(userId) => active.some((s) => s.userId === userId)}
          callOnly={!canManageAnyEvent(ability)}
          onAdd={async (candidate, role) => {
            const outcome = await runner.add(candidate, role);
            if (outcome.ok) setAdding(false);
            return outcome;
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </Panel>
  );
}

/** Uma role do evento: confirmados nas vagas e, abaixo, a espera daquela role na ordem (Q27). */
/**
 * Taxa de entrada do evento (TASK-058, F6-12), editada por quem conduz enquanto as inscrições estão
 * abertas. Fica no cabeçalho do evento, junto das ações de estado: é uma decisão do mesmo momento
 * ("quanto vou cobrar para filtrar essa lista"), não uma configuração escondida num diálogo.
 *
 * Sem teto de propósito: quem calibra o filtro é o caller. O texto diz o que o número faz, porque é
 * Buffunfa saindo da carteira de quem se inscreve — e que ela **some**, em vez de virar lucro dele.
 */
function EntryFeeEditor({ event, onChanged }: { event: EventDto; onChanged: () => void }) {
  const id = useId();
  const [value, setValue] = useState(event.entryFee);
  const [busy, setBusy] = useState(false);
  const parsed = entryFeeSchema().safeParse(value.trim() === "" ? "0" : value.trim());
  const dirty = parsed.success && parsed.data !== BigInt(event.entryFee);

  async function save() {
    if (!parsed.success) return toast.error(firstIssue(parsed.error));
    setBusy(true);
    try {
      const saved = await api.setEventEntryFee(event.id, parsed.data);
      toast.success("Taxa de entrada salva", { description: `${saved.name}: ${entryFeeLabel(BigInt(saved.entryFee))}.` });
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível salvar a taxa de entrada."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border bg-muted/40 p-3">
      <Label htmlFor={id}>Taxa de entrada em Buffunfa</Label>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <Input
          id={id}
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && dirty) void save();
          }}
          placeholder="0"
          aria-describedby={`${id}-hint`}
          aria-invalid={!parsed.success}
          className="num w-32"
        />
        <Button size="sm" disabled={busy || !dirty} onClick={() => void save()}>
          <Coins />
          Salvar taxa
        </Button>
      </div>
      <p id={`${id}-hint`} className="mt-2 text-sm text-muted-foreground">
        <span className="num font-medium text-foreground">0</span> = entrada gratuita. Cobrada de cada pessoa na hora em que ela se inscreve; quem desistir antes do
        início recebe de volta. A Buffunfa cobrada some — ela não vai para você nem para ninguém. Depois que as inscrições fecharem o valor não muda mais.
      </p>
    </div>
  );
}

function RoleRoster({
  role,
  roles,
  signups,
  members,
  ownerUserId,
  canMove,
  canTransfer,
  onMove,
  onTransfer,
  slotsEditable,
  eventId,
  eventStatus,
  onSlotsSaved,
  running,
}: {
  role: RoleView;
  roles: RoleView[];
  signups: EventSignupListItemDto[];
  members: EventMemberDto[];
  ownerUserId: string;
  canMove: boolean;
  canTransfer: boolean;
  onMove: (signup: EventSignupDto, target: { target: "waitlist" } | { target: "role"; slotId: string }, what: string) => Promise<void>;
  onTransfer: (signup: EventSignupDto) => Promise<void>;
  slotsEditable: boolean;
  eventId: string;
  eventStatus: EventStatus;
  onSlotsSaved: () => void;
  /** Ações com o evento em andamento; ausente quando quem olha só lê, ou o evento está em outro estado. */
  running?: RunningRosterControls;
}) {
  const confirmed = signups.filter((s) => s.status === "confirmed");
  // `position` é a posição real da fila desde a TASK-066 (o repo renumera a espera a cada saída), então
  // o painel mostra o mesmo número que a API e o card do membro, sem contar índice por cima da lista.
  const waitlist = signups.filter((s) => s.status === "waitlist").sort((a, b) => a.position - b.position);

  /** Uma linha da role: com o evento em andamento e permissão, ganha o menu da pessoa; senão, a linha de sempre. */
  const row = (signup: EventSignupListItemDto) =>
    running ? (
      <RunningSignupRow
        key={signup.id}
        signup={signup}
        nick={nickOf(signup.userId, members)}
        gameNick={gameNickOf(signup.userId, members)}
        isOwner={signup.userId === ownerUserId}
        roles={roles}
        busy={running.busy(signup.userId)}
        canTransfer={running.canTransfer}
        onChange={(target) => running.onChange(signup, target)}
        onAccept={(target) => running.onAccept(signup, target)}
        onRemove={() => running.onRemove(signup)}
        onTransfer={() => void onTransfer(signup)}
      />
    ) : (
      <SignupRow
        key={signup.id}
        signup={signup}
        members={members}
        roles={roles}
        isOwner={signup.userId === ownerUserId}
        canMove={canMove}
        canTransfer={canTransfer}
        onMove={onMove}
        onTransfer={onTransfer}
      />
    );

  const [roleDialog, setRoleDialog] = useState<"rename" | "remove" | null>(null);

  return (
    <section id={sectionId(role.slotId)} tabIndex={-1} className={cn("px-4 py-3", SECTION_FOCUS)} aria-label={`Role ${role.name}`}>
      {/* Cabeçalho da role (nome, confirmados/vagas e "Mudar vagas") é do editor; a descrição (TASK-039)
          vem junto, sob o nome, porque é por ela que o caller julga se a pessoa certa está na role. */}
      <RoleSlotsEditor
        eventId={eventId}
        eventStatus={eventStatus}
        role={role}
        editable={slotsEditable}
        onSaved={onSlotsSaved}
        actions={slotsEditable ? <RoleActionsMenu role={role} onRename={() => setRoleDialog("rename")} onRemove={() => setRoleDialog("remove")} /> : undefined}
      />
      {roleDialog === "rename" && <RenameRoleDialog eventId={eventId} role={role} onClose={() => setRoleDialog(null)} onChanged={onSlotsSaved} />}
      {roleDialog === "remove" && <RemoveRoleDialog eventId={eventId} role={role} onClose={() => setRoleDialog(null)} onChanged={onSlotsSaved} />}

      <ul className="mt-2 space-y-1.5">
        {confirmed.map(row)}
        {confirmed.length === 0 && <li className="text-sm text-muted-foreground">Vaga livre.</li>}
      </ul>

      {waitlist.length > 0 && (
        <div className="mt-3 rounded-lg border border-dashed p-2">
          {/* Com o evento em andamento a faixa fala do que muda: com taxa, dar vaga cobra de novo; sem taxa, não se fala de taxa. */}
          <p className={cn("mb-1.5 flex items-start gap-1.5", running ? "text-sm" : "text-xs text-muted-foreground")}>
            <ListOrdered className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {running ? waitlistBand(running.hasFee) : "Lista de espera desta role"}
          </p>
          <ul className="space-y-1.5">{waitlist.map(row)}</ul>
        </div>
      )}
    </section>
  );
}

function SignupRow({
  signup,
  members,
  roles,
  isOwner,
  canMove,
  canTransfer,
  onMove,
  onTransfer,
}: {
  signup: EventSignupDto;
  members: EventMemberDto[];
  roles: RoleView[];
  isOwner: boolean;
  canMove: boolean;
  canTransfer: boolean;
  onMove: (signup: EventSignupDto, target: { target: "waitlist" } | { target: "role"; slotId: string }, what: string) => Promise<void>;
  onTransfer: (signup: EventSignupDto) => Promise<void>;
}) {
  const nick = nickOf(signup.userId, members);
  const gameNick = gameNickOf(signup.userId, members);
  /**
   * Destinos do caller (TASK-063). Confirmado só vê as outras roles — mandar para a role onde já está
   * seria um clique sem efeito. Quem está na espera vê **todas**, inclusive a sua própria: devolver
   * alguém da espera para a vaga livre daquela role é justamente o movimento que faltava.
   */
  const targets = signup.status === "waitlist" ? roles : roles.filter((r) => r.slotId !== signup.slotId);

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="min-w-0 flex-1 basis-36 text-sm sm:basis-auto">
        {signup.status === "waitlist" && <span className="num mr-1.5 text-muted-foreground">{signup.position}º</span>}
        <NickCopy nick={nick} gameNick={gameNick} />
        {isOwner && <Crown className="ml-1.5 inline size-3.5 text-muted-foreground" aria-label="caller do evento" />}
      </span>
      <span className="flex items-center gap-1.5">
        {gameNick ? <InviteCopyButton userId={signup.userId} gameNick={gameNick} /> : <NoNickNote />}
      </span>
      {canMove && (
        <span className="flex flex-wrap items-center gap-1">
          {signup.status === "confirmed" && (
            <Button variant="outline" size="xs" onClick={() => void onMove(signup, { target: "waitlist" }, "a lista de espera")}>
              ↓ espera
            </Button>
          )}
          {targets.map((role) => (
            <RoleTargetButton
              key={role.slotId}
              role={role}
              unavailableReason={role.full ? "lotada" : undefined}
              onMove={() => void onMove(signup, { target: "role", slotId: role.slotId }, role.name)}
            />
          ))}
          {canTransfer && !isOwner && (
            <Button variant="ghost" size="xs" onClick={() => void onTransfer(signup)}>
              <Crown />
              Passar o comando
            </Button>
          )}
        </span>
      )}
    </li>
  );
}

/**
 * Cancelamento (TASK-025, Q26). Confirmação com motivo opcional: quem cancela escreve uma frase e ela
 * vira o aviso que o inscrito lê no embed do Discord e no painel — sem isso o evento só some da lista
 * e cada um inventa uma explicação. O botão destrutivo diz exatamente o que vai acontecer.
 */
function CancelEventDialog({ event, busy, onClose, onConfirm }: { event: EventDto; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const id = useId();
  const [reason, setReason] = useState("");
  const confirmed = event.status === "running";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar {event.name}?</DialogTitle>
          <DialogDescription>
            Não volta atrás: todas as inscrições são canceladas e o evento não aceita mais inscrição nem distribuição de loot.
            {confirmed && " O evento já começou, então a galera volta para Aguardando Evento e o canal de voz é apagado."}
          </DialogDescription>
        </DialogHeader>
        <div>
          <Label htmlFor={id}>Motivo (opcional)</Label>
          <Textarea
            id={id}
            autoFocus
            value={reason}
            rows={2}
            maxLength={EVENT_CANCEL_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ex: não fechamos grupo, remarcado para amanhã 21h"
            className="mt-1.5 min-h-16"
          />
          <p className="mt-1.5 text-xs text-muted-foreground">Os inscritos leem isso no canal de eventos e no painel.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => onConfirm(reason.trim())}>
            <X />
            Cancelar evento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Arquivamento (TASK-044, AC#3). Confirmação obrigatória e sem campo nenhum: o valor da tela é dizer
 * o que se perde. `finished` continua aceitando corrigir a taxa e os splits, e é justamente isso que
 * some aqui — quem clica precisa ler essa frase antes, não descobrir com um 409 depois.
 */
function ArchiveEventDialog({ event, busy, onClose, onConfirm }: { event: EventDto; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Arquivar {event.name}?</DialogTitle>
          <DialogDescription>
            Não volta atrás: depois de arquivado, os dados do evento, a taxa e os loot splits não podem mais ser editados. Confira o acerto da prata antes.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button autoFocus disabled={busy} onClick={onConfirm}>
            <Archive />
            Arquivar evento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Criação de evento a partir de template (Q9): as roles e vagas são copiadas do template no ato. */
function CreateEventDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (event: EventDto) => void }) {
  const ids = { name: useId(), description: useId() };
  const [templates, setTemplates] = useState<EventTemplateDto[] | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [schedule, setSchedule] = useState<ScheduleDraft>({ startsAt: "", signupsCloseAt: "" });
  const [partial, setPartial] = useState<PartialFields>(NO_PARTIAL);
  const startRef = useRef<HTMLInputElement>(null);
  const closesRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchEventTemplates()
      .then((list) => {
        const active = list.filter((t) => t.active);
        setTemplates(active);
        setTemplateId((current) => current ?? active[0]?.id ?? null);
      })
      .catch((e: unknown) => toast.error(errorText(e, "Erro ao carregar os templates.")));
  }, []);

  const template = templates?.find((t) => t.id === templateId) ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    // Data incompleta não vira "sem horário": o campo ganha a mensagem e o foco, e nada é criado.
    const flags = readPartial(startRef.current, closesRef.current);
    if (flags.startsAt || flags.signupsCloseAt) {
      setPartial(flags);
      focusPartial(flags, startRef.current, closesRef.current);
      return;
    }
    if (!templateId) return toast.error("Escolha um template para o evento.");
    // Horário de Brasília, nunca o fuso do navegador (ver `lib/schedule.ts`).
    const startsAt = brasiliaInputToIso(schedule.startsAt);
    const signupsCloseAt = brasiliaInputToIso(schedule.signupsCloseAt);
    if (startsAt === undefined || signupsCloseAt === undefined) return toast.error("Corrija o horário digitado.");
    const body = { templateId, name, description, startsAt, signupsCloseAt };
    const parsed = eventCreateSchema.safeParse(body);
    if (!parsed.success) return toast.error(firstIssue(parsed.error));
    setBusy(true);
    try {
      const event = await api.createEvent(body);
      toast.success("Evento criado", { description: `${event.name}: ${event.totalSlots} vagas. Abra as inscrições quando quiser.` });
      onCreated(event);
    } catch (err) {
      toast.error(errorText(err, "Não foi possível criar o evento."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Novo evento</DialogTitle>
          <DialogDescription>O template define as roles e as vagas. O evento nasce em rascunho: ninguém entra até você abrir as inscrições.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <fieldset>
            <legend className="text-sm font-medium">Template</legend>
            {templates === null && <Skeleton className="mt-2 h-8 w-full" />}
            {templates?.length === 0 && (
              <p className="mt-2 text-sm text-muted-foreground">Nenhum template ativo. Crie um em Templates antes de abrir evento.</p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(templates ?? []).map((t) => (
                <Button key={t.id} type="button" variant={t.id === templateId ? "default" : "outline"} size="sm" onClick={() => setTemplateId(t.id)}>
                  {t.name}
                  <span className="num opacity-70">{t.totalSlots}</span>
                </Button>
              ))}
            </div>
            {template && (
              <p className="mt-2 text-xs text-muted-foreground">
                {template.roles.map((r) => `${r.slots} ${r.name}`).join(" · ")}
              </p>
            )}
          </fieldset>

          <div>
            <Label htmlFor={ids.name}>Nome do evento</Label>
            <Input
              id={ids.name}
              autoFocus
              value={name}
              maxLength={EVENT_TEMPLATE_NAME_MAX}
              onChange={(e) => setName(e.target.value)}
              placeholder={template ? `Ex: ${template.name} das 21h` : "Ex: DG das 21h"}
              className="mt-1.5"
            />
          </div>
          <div>
            <Label htmlFor={ids.description}>Observações (opcional)</Label>
            <Textarea
              id={ids.description}
              value={description}
              rows={2}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ex: set de T7 pra cima, ponto de encontro em Martlock"
              className="mt-1.5 min-h-16"
            />
          </div>
          <ScheduleFields
            value={schedule}
            partial={partial}
            onChange={(next, flags) => {
              setSchedule(next);
              setPartial(flags);
            }}
            locked={busy}
            closeError={scheduleOrderError(schedule)}
            startsRef={startRef}
            closesRef={closesRef}
          />

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" aria-disabled={busy || !templateId || undefined} className="aria-disabled:pointer-events-none aria-disabled:opacity-50">
              <CalendarPlus />
              Criar evento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
