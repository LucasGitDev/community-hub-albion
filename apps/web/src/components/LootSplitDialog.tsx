import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LoaderCircle, RefreshCw } from "lucide-react";
import type { LootSplitDto } from "@albion-hub/shared";
import { errorText } from "@/api/http";
import * as splitsApi from "@/api/splits";
import { EventCode } from "@/components/events";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { SplitPayments } from "@/components/SplitPayments";

/** O que o diálogo precisa para se apresentar; o nome do evento vem da lista, quando ela o conhece. */
export interface LootSplitTarget {
  eventId: string;
  splitId: string;
  eventName?: string;
  eventCode?: string;
}

/**
 * Leva aberta da página de levas (TASK-103): quem recebeu, pessoa por pessoa, com o mesmo conteúdo da aba Acerto.
 * Só leitura: desfazer e estornar ficam no evento, e o botão "Abrir no evento" leva até a aba Acerto. O alvo fica na
 * URL, então o link desta leva abre o mesmo diálogo.
 */
export function LootSplitDialog({ target, onClose }: { target: LootSplitTarget; onClose: () => void }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; split: LootSplitDto | null; index: number }>({
    status: "loading",
  });
  const [attempt, setAttempt] = useState(0);

  // Acerto do evento, da mesma rota que a aba Acerto usa. A leva é achada pelo id e recebe o número entre as confirmadas.
  useEffect(() => {
    let alive = true;
    splitsApi
      .fetchEventSplits(target.eventId)
      .then(({ splits }) => {
        if (!alive) return;
        const confirmed = splits.filter((s) => s.status === "confirmed");
        const position = confirmed.findIndex((s) => s.id === target.splitId);
        setState({ status: "ready", split: position === -1 ? null : confirmed[position]!, index: position + 1 });
      })
      .catch((e: unknown) => {
        if (alive) setState({ status: "error", message: errorText(e, "Não foi possível carregar esta leva.") });
      });
    return () => {
      alive = false;
    };
  }, [target.eventId, target.splitId, attempt]);

  const title = state.status === "ready" && state.split ? `Leva ${state.index}` : "Leva";
  // Foco inicial previsível: o título da leva, e não o primeiro controle (que seria o X ou um botão de pessoa).
  const titleRef = useRef<HTMLHeadingElement>(null);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
            {title}
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2">
            {target.eventName ? <span className="break-words">{target.eventName}</span> : <span>Evento</span>}
            {target.eventCode && <EventCode code={target.eventCode} className="text-xs" />}
          </DialogDescription>
        </DialogHeader>

        {state.status === "loading" && (
          <div className="space-y-2" aria-busy="true">
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Carregando quem recebeu…
            </p>
            <Skeleton className="h-24 w-full motion-reduce:animate-none" />
          </div>
        )}

        {state.status === "error" && (
          <div role="alert" className="space-y-2 text-sm">
            <p className="text-destructive">{state.message}</p>
            <Button type="button" variant="outline" size="sm" className="press min-h-11 md:min-h-8" onClick={() => {
                setState({ status: "loading" });
                setAttempt((n) => n + 1);
              }}>
              <RefreshCw />
              Tentar de novo
            </Button>
          </div>
        )}

        {state.status === "ready" && !state.split && (
          <p className="rounded-xl border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">Esta leva não está mais confirmada neste evento.</p>
        )}

        {state.status === "ready" && state.split && <SplitPayments eventId={target.eventId} split={state.split} index={state.index} onChanged={() => undefined} readOnly />}

        {/* No celular o rodapé empilha na ordem do DOM: "Abrir no evento" acima de "Fechar". */}
        <DialogFooter className="flex-col sm:flex-row">
          <Button asChild variant="outline" className="press max-sm:min-h-11">
            <Link to={`/staff/eventos?evento=${target.eventId}`}>Abrir no evento</Link>
          </Button>
          <Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
