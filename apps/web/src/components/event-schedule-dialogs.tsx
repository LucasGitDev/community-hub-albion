import type { EventDto } from "@albion-hub/shared";
import { eventStatusLabel } from "@albion-hub/shared";
import { CalendarClock, DoorOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { ScheduleFields } from "@/components/schedule-fields";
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
 * desliga o envio e diz o estado novo: quem decide é a API, a tela só não deixa mandar às cegas.
 */

/** Política de fechar e foco compartilhada pelos dois diálogos. */
function useGuardedSave(busy: boolean) {
  return {
    guardClose: (open: boolean, onClose: () => void) => {
      if (!open && !busy) onClose();
    },
    /** Esc e clique fora não fecham enquanto a gravação corre. */
    guardDismiss: (e: Event) => {
      if (busy) e.preventDefault();
    },
  };
}

/** Foco de volta ao botão que abriu. Se ele sumiu (estado mudou), cai no botão de fallback, que continua na tela. */
function returnFocus(e: Event, ids: { returnId: string; fallbackId?: string }) {
  e.preventDefault();
  const target = document.getElementById(ids.returnId) ?? (ids.fallbackId ? document.getElementById(ids.fallbackId) : null);
  target?.focus();
}

/** Mudança de estado com o diálogo aberto: a tela congela a edição e diz em que estado o evento está agora. */
function StaleNotice({ openedStatus, currentStatus }: { openedStatus: EventDto["status"]; currentStatus: EventDto["status"] }) {
  return (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
      O evento mudou de {eventStatusLabel(openedStatus)} para {eventStatusLabel(currentStatus)} enquanto você editava. Feche e confira antes de mexer de novo.
    </p>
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
  const [openedStatus] = useState(event.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);
  const startRef = useRef<HTMLInputElement>(null);
  const [now] = useState(() => Date.now());
  const { guardClose, guardDismiss } = useGuardedSave(busy);

  const body = scheduleBody(event, draft);
  const orderError = scheduleOrderError(draft);
  const invalid = scheduleInputInvalid(draft);
  const stale = event.status !== openedStatus;
  const canSave = !busy && !stale && hasScheduleChange(body) && !orderError && !invalid;
  const warnClosingPassed = closingPassedWhileOpen(event.status, draft, now);

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      await api.changeEventSchedule(event.id, body);
      toast.success("Horário salvo", { description: "O embed do Discord já mostra o horário novo." });
      onSaved();
    } catch (e) {
      setError({ message: errorText(e, "Não foi possível salvar o horário.") });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => guardClose(open, onClose)}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        showCloseButton={!busy}
        onEscapeKeyDown={guardDismiss}
        onPointerDownOutside={guardDismiss}
        onInteractOutside={guardDismiss}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          startRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => returnFocus(e, { returnId: `${event.id}-schedule`, fallbackId: `${event.id}-schedule` })}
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
          <ScheduleFields value={draft} onChange={setDraft} disabled={busy || stale} closeError={orderError} startsRef={startRef} />
          {warnClosingPassed && (
            <p role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
              <CalendarClock className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span>As inscrições estão abertas e esse fechamento já passou: elas fecham em instantes, na próxima verificação automática.</span>
            </p>
          )}
          <SaveError error={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" className="h-11 sm:h-9" disabled={!canSave}>
              {busy ? "Salvando…" : "Salvar horário"}
            </Button>
          </DialogFooter>
          {!hasScheduleChange(body) && !busy && !stale && <p className="text-right text-xs text-muted-foreground">Mude um horário para salvar.</p>}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Reabre inscrições fechadas antes do início. Horário ainda válido: diálogo curto de confirmação. Início ou
 * fechamento já passados: pede horário novo ou "Sem horário" para cada um, com o motivo escrito, e só libera
 * o botão quando nada mais estiver passado.
 */
export function ReopenEventDialog({
  event,
  onClose,
  onDone,
  returnFocusId,
  fallbackFocusId,
}: {
  event: EventDto;
  onClose: () => void;
  onDone: () => void;
  returnFocusId: string;
  fallbackFocusId: string;
}) {
  const [draft, setDraft] = useState<ScheduleDraft>(() => draftFromEvent(event));
  const [openedStatus] = useState(event.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);
  const [now] = useState(() => Date.now());
  const [askedAtOpen] = useState(() => needsReopenSchedule(reopenBlockers(draftFromEvent(event), now)));
  const startRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  /** Após reabrir, o botão de reabrir some no mesmo render: o foco vai para o botão de fallback (Mudar horário). */
  const closeTargetRef = useRef<string>(returnFocusId);
  const { guardClose, guardDismiss } = useGuardedSave(busy);

  const blockers = reopenBlockers(draft, now);
  const needsSchedule = needsReopenSchedule(blockers);
  // Sempre o diff do formulário: no caso simples o rascunho é o gravado, então o corpo sai vazio. Filtrar por
  // `needsSchedule` mandava `{}` justo quando o horário ficava resolvido, e a API recusava de novo.
  const body = scheduleBody(event, draft);
  const orderError = scheduleOrderError(draft);
  const invalid = scheduleInputInvalid(draft);
  const stale = event.status !== openedStatus;
  const canReopen = !busy && !stale && !needsSchedule && !orderError && !invalid;

  async function reopen() {
    if (!canReopen) return;
    setBusy(true);
    setError(null);
    try {
      await api.reopenEvent(event.id, body);
      closeTargetRef.current = fallbackFocusId;
      toast.success(`${event.name}: inscrições abertas de novo`, { description: "Confirmados, espera e taxas ficaram como estavam." });
      onDone();
    } catch (e) {
      setError({ message: errorText(e, "Não foi possível reabrir as inscrições.") });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => guardClose(open, onClose)}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        showCloseButton={!busy}
        onEscapeKeyDown={guardDismiss}
        onPointerDownOutside={guardDismiss}
        onInteractOutside={guardDismiss}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (askedAtOpen ? startRef.current : backRef.current)?.focus();
        }}
        onCloseAutoFocus={(e) => returnFocus(e, { returnId: closeTargetRef.current, fallbackId: fallbackFocusId })}
      >
        <DialogHeader>
          <DialogTitle>{needsSchedule ? "Escolha o horário antes de reabrir" : `Reabrir inscrições de ${event.name}?`}</DialogTitle>
          <DialogDescription>
            {needsSchedule
              ? "Confirmados, espera e taxas continuam como estão. Só o horário que já passou precisa mudar."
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
          {needsSchedule && (
            <>
              <ScheduleFields value={draft} onChange={setDraft} disabled={busy || stale} closeError={orderError} startsRef={startRef} />
              <ul className="space-y-1.5 text-sm text-foreground">
                {blockers.startedPassed && <li className="flex gap-2">{REOPEN_BLOCKER_TEXT.startedPassed}</li>}
                {blockers.closingPassed && <li className="flex gap-2">{REOPEN_BLOCKER_TEXT.closingPassed}</li>}
              </ul>
            </>
          )}
          <SaveError error={error} />
          <DialogFooter>
            <Button ref={backRef} type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" variant="outline" className="h-11 sm:h-9" disabled={!canReopen}>
              <DoorOpen />
              {busy ? "Reabrindo…" : "Reabrir inscrições"}
            </Button>
          </DialogFooter>
          {needsSchedule && !canReopen && !busy && !stale && (
            <p className="text-right text-xs text-muted-foreground">
              {orderError ?? (invalid ? "Corrija o horário digitado." : "Escolha um horário ou deixe sem horário para liberar.")}
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
