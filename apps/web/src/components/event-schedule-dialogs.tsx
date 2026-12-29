import type { EventDto } from "@albion-hub/shared";
import { eventStatusLabel, REOPEN_CLOSING_PASSED_ERROR, REOPEN_STARTED_ERROR } from "@albion-hub/shared";
import { CalendarClock, DoorOpen } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { NO_PARTIAL, type PartialFields, focusPartial, readPartial, ScheduleFields } from "@/components/schedule-fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  REOPEN_BLOCKER_TEXT,
  closingPassedWhileOpen,
  draftFromEvent,
  hasScheduleChange,
  needsReopenSchedule,
  reopenBlockers,
  scheduleBody,
  scheduleInputInvalid,
  scheduleOrderError,
  type ScheduleDraft,
} from "@/lib/schedule";

/**
 * Diálogos de horário e de reabertura da Central (TASK-094). Os dois seguem a mesma regra de gravação:
 * enquanto a API responde, nada fecha (Esc, clique fora, X); o envio é único; erro mostra a frase da API,
 * mantém o formulário e leva o foco para a mensagem. Evento que mudou de estado com o diálogo aberto
 * desliga o envio e diz o estado novo.
 *
 * "Agora" é recalculado a cada edição e a cada recusa da API: o relógio da abertura envelhece, e um
 * fechamento que passa com o diálogo aberto precisa virar campo para a pessoa resolver, não um botão morto.
 */

/** Relógio do diálogo, lido só em handler (nunca no render): o "agora" do diálogo é estado, recontado a cada edição e recusa. */
function clockNow(): number {
  return Date.now();
}

/** Esc e clique fora não fecham enquanto a gravação corre. */
function guardDismiss(busy: boolean) {
  return (e: Event) => {
    if (busy) e.preventDefault();
  };
}

/** Foco de volta ao elemento pelo id. Se ele sumiu, nada é focado (o diálogo já fechou). */
function returnFocus(e: Event, id: string) {
  e.preventDefault();
  document.getElementById(id)?.focus();
}

/** Mudança de estado com o diálogo aberto: a tela congela a edição e diz em que estado o evento está agora. */
function StaleNotice({ openedStatus, currentStatus }: { openedStatus: EventDto["status"]; currentStatus: EventDto["status"] }) {
  return (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
      O evento mudou de {eventStatusLabel(openedStatus)} para {eventStatusLabel(currentStatus)} enquanto você editava. Feche e confira antes de mexer de novo.
    </p>
  );
}

/** Motivo do botão desligado, acima dos botões e ligado a eles por aria-describedby. */
function DisabledReason({ id, reason }: { id: string; reason: string | null }) {
  if (!reason) return null;
  return (
    <p id={id} className="text-right text-sm text-muted-foreground">
      {reason}
    </p>
  );
}

/** Aviso para leitor de tela de "Salvando…", com a região sempre no DOM para anunciar a troca. */
function BusyStatus({ busy, text }: { busy: boolean; text: string }) {
  return (
    <span role="status" className="sr-only">
      {busy ? text : ""}
    </span>
  );
}

/** Erro da API num lugar só: a frase vem pronta, e o foco vai para ela. */
function SaveError({ error }: { error: { message: string } | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [error]);
  if (!error) return null;
  return (
    <p ref={ref} role="alert" tabIndex={-1} className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {error.message}
    </p>
  );
}

/**
 * Mudar início e fechamento de um evento que ainda não começou (rascunho, aberto ou fechado). Manda só o
 * que mudou; sem mudança, Salvar fica desligado.
 */
export function ScheduleEventDialog({ event, onClose, onSaved }: { event: EventDto; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<ScheduleDraft>(() => draftFromEvent(event));
  const [partial, setPartial] = useState<PartialFields>(NO_PARTIAL);
  const [openedStatus] = useState(event.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const startRef = useRef<HTMLInputElement>(null);
  const closesRef = useRef<HTMLInputElement>(null);
  const reasonId = useId();

  const body = scheduleBody(event, draft);
  const orderError = scheduleOrderError(draft, event);
  const invalid = scheduleInputInvalid(draft);
  const hasPartial = partial.startsAt || partial.signupsCloseAt;
  const stale = event.status !== openedStatus;
  const canSave = !busy && !stale && !hasPartial && hasScheduleChange(body) && !orderError && !invalid;
  const warnClosingPassed = closingPassedWhileOpen(event.status, draft, now, event);
  const reason = busy || stale
    ? null
    : hasPartial
      ? "Corrija o horário incompleto para salvar."
      : (orderError ? "Corrija a ordem dos horários para salvar." : invalid ? "Corrija o horário digitado." : hasScheduleChange(body) ? null : "Mude um horário para salvar.");

  async function save() {
    if (busy) return;
    // Incompleto não é vazio: o campo ganha a mensagem e o foco, e nada sai na rede.
    const flags = readPartial(startRef.current, closesRef.current);
    if (flags.startsAt || flags.signupsCloseAt) {
      setPartial(flags);
      focusPartial(flags, startRef.current, closesRef.current);
      return;
    }
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      await api.changeEventSchedule(event.id, body);
      toast.success("Horário salvo");
      onSaved();
    } catch (e) {
      setNow(clockNow());
      setError({ message: errorText(e, "Não foi possível salvar o horário.") });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!busy}
        onEscapeKeyDown={guardDismiss(busy)}
        onPointerDownOutside={guardDismiss(busy)}
        onInteractOutside={guardDismiss(busy)}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          startRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => returnFocus(e, `${event.id}-schedule`)}
      >
        <DialogHeader>
          <DialogTitle>Mudar horário</DialogTitle>
          <DialogDescription>
            {event.name}. O horário aparece no embed do Discord, e o fechamento automático segue o que você marcar aqui.
          </DialogDescription>
        </DialogHeader>
        <form
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-4"
        >
          {stale && <StaleNotice openedStatus={openedStatus} currentStatus={event.status} />}
          {/* Cada edição reconta o "agora": o aviso de fechamento passado vale para o horário que está na tela. */}
          <ScheduleFields
            value={draft}
            partial={partial}
            onChange={(next, flags) => {
              setDraft(next);
              setPartial(flags);
              setNow(clockNow());
            }}
            locked={busy || stale}
            closeError={orderError}
            startsRef={startRef}
            closesRef={closesRef}
          />
          {warnClosingPassed && (
            <p role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
              <CalendarClock className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span>As inscrições estão abertas e esse fechamento já passou: elas fecham em instantes, na próxima verificação automática.</span>
            </p>
          )}
          <SaveError error={error} />
          <BusyStatus busy={busy} text="Salvando…" />
          <DisabledReason id={reasonId} reason={reason} />
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button
              type="submit"
              className="h-11 aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:h-9"
              aria-disabled={!canSave || undefined}
              aria-describedby={reason ? reasonId : undefined}
            >
              {busy ? "Salvando…" : "Salvar horário"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Frases da API que pedem horário na reabertura: quando uma delas volta, o diálogo mostra os campos. */
const REOPEN_SCHEDULE_REFUSALS: readonly string[] = [REOPEN_STARTED_ERROR, REOPEN_CLOSING_PASSED_ERROR];

/**
 * Reabre inscrições fechadas antes do início. Horário ainda válido: diálogo curto de confirmação. Início ou
 * fechamento já passados: pede horário novo ou "Sem horário" para cada um, com o motivo escrito, e só libera
 * o botão quando nada mais estiver passado.
 *
 * Os campos entram uma vez e ficam: decidido na abertura, ou quando uma recusa da API mostra que algo já
 * passou. Resolver um motivo tira a linha dele e libera o botão, mas não some com o campo nem com o foco
 * de quem está digitando.
 */
export function ReopenEventDialog({
  event,
  onClose,
  onDone,
  returnFocusId,
  successFocusId,
}: {
  event: EventDto;
  onClose: () => void;
  onDone: () => void;
  /** Botão que abriu o diálogo: o foco volta a ele se o evento ainda estiver fechado. */
  returnFocusId: string;
  /** Depois de reabrir o botão de reabrir some: o foco vai para este (Mudar horário). */
  successFocusId: string;
}) {
  const [draft, setDraft] = useState<ScheduleDraft>(() => draftFromEvent(event));
  const [partial, setPartial] = useState<PartialFields>(NO_PARTIAL);
  const [openedStatus] = useState(event.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [asks, setAsks] = useState(() => needsReopenSchedule(reopenBlockers(draftFromEvent(event), now, event)));
  const startRef = useRef<HTMLInputElement>(null);
  const closesRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const closeTargetRef = useRef<string>(returnFocusId);
  const reasonId = useId();

  const blockers = reopenBlockers(draft, now, event);
  const needsSchedule = needsReopenSchedule(blockers);
  // Uma vez que o horário foi pedido, fica pedido: os campos não somem enquanto a pessoa digita.
  if (needsSchedule && !asks) setAsks(true);
  const showSchedule = asks || needsSchedule;
  // Sempre o diff do formulário: no caso simples o rascunho é o gravado, então o corpo sai vazio.
  const body = scheduleBody(event, draft);
  const orderError = scheduleOrderError(draft, event);
  const invalid = scheduleInputInvalid(draft);
  const hasPartial = partial.startsAt || partial.signupsCloseAt;
  const stale = event.status !== openedStatus;
  const canReopen = !busy && !stale && !hasPartial && !needsSchedule && !orderError && !invalid;
  // Frase que a API acabou de devolver aparece uma vez só: no alerta, não também na lista de bloqueios.
  const candidates: (string | null)[] = [
    blockers.startedPassed ? REOPEN_BLOCKER_TEXT.startedPassed : null,
    blockers.closingPassed ? REOPEN_BLOCKER_TEXT.closingPassed : null,
  ];
  const listedBlockers = candidates.filter((t): t is string => t !== null && t !== error?.message);
  const reason = busy || stale || !showSchedule
    ? null
    : hasPartial
      ? "Corrija o horário incompleto para reabrir."
      : (orderError ? "Corrija a ordem dos horários para reabrir." : invalid ? "Corrija o horário digitado." : needsSchedule ? "Escolha um horário ou deixe sem horário para liberar." : null);

  async function reopen() {
    if (busy) return;
    const flags = readPartial(startRef.current, closesRef.current);
    if (flags.startsAt || flags.signupsCloseAt) {
      setPartial(flags);
      focusPartial(flags, startRef.current, closesRef.current);
      return;
    }
    if (!canReopen) return;
    setBusy(true);
    setError(null);
    try {
      await api.reopenEvent(event.id, body);
      closeTargetRef.current = successFocusId;
      toast.success(`${event.name}: inscrições abertas de novo`, { description: "Confirmados, espera e taxas ficaram como estavam." });
      onDone();
    } catch (e) {
      const message = errorText(e, "Não foi possível reabrir as inscrições.");
      // Recontar o "agora" e, se a API disse que algo já passou, mostrar os campos com a frase dela.
      setNow(clockNow());
      if (REOPEN_SCHEDULE_REFUSALS.includes(message)) setAsks(true);
      setError({ message });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!busy}
        onEscapeKeyDown={guardDismiss(busy)}
        onPointerDownOutside={guardDismiss(busy)}
        onInteractOutside={guardDismiss(busy)}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (showSchedule ? startRef.current : backRef.current)?.focus();
        }}
        onCloseAutoFocus={(e) => returnFocus(e, closeTargetRef.current)}
      >
        <DialogHeader>
          <DialogTitle>{showSchedule ? "Escolha o horário antes de reabrir" : `Reabrir inscrições de ${event.name}?`}</DialogTitle>
          <DialogDescription>
            {showSchedule
              ? "Confirmados, espera e taxas continuam como estão. Escolha um horário ou deixe sem horário para o que já passou."
              : "Confirmados, espera e taxas ficam como estão. Quem está na espera ocupa vaga livre, se houver. O horário não muda."}
          </DialogDescription>
        </DialogHeader>
        <form
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault();
            void reopen();
          }}
          className="space-y-4"
        >
          {stale && <StaleNotice openedStatus={openedStatus} currentStatus={event.status} />}
          {showSchedule && (
            <>
              {/* Cada edição reconta o "agora", para o bloqueio refletir o horário que está na tela. */}
              <ScheduleFields
                value={draft}
                partial={partial}
                onChange={(next, flags) => {
                  setDraft(next);
                  setPartial(flags);
                  setNow(clockNow());
                }}
                locked={busy || stale}
                closeError={orderError}
                startsRef={startRef}
                closesRef={closesRef}
              />
              {listedBlockers.length > 0 && (
                <ul className="space-y-1.5 text-sm text-foreground">
                  {listedBlockers.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          <SaveError error={error} />
          <BusyStatus busy={busy} text="Reabrindo…" />
          <DisabledReason id={reasonId} reason={reason} />
          <DialogFooter>
            <Button ref={backRef} type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button
              type="submit"
              variant="outline"
              className="h-11 aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:h-9"
              aria-disabled={!canReopen || undefined}
              aria-describedby={reason ? reasonId : undefined}
            >
              <DoorOpen />
              {busy ? "Reabrindo…" : "Reabrir inscrições"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
