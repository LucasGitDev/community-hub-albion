import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, ShieldCheck, TriangleAlert, UserX } from "lucide-react";
import { Link } from "react-router";
import type { BlacklistEntryView } from "@albion-hub/shared";
import { BlacklistApiError, removeBlacklistEntry } from "@/api/blacklist";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { identifierLabel } from "@/lib/blacklist";

/**
 * Tirar uma entrada da blacklist (TASK-114.02, BL8). Confirma o que vai acontecer: a entrada sai da lista e fica no
 * histórico. Pessoa ainda banida não sai: a API responde 409, e o diálogo diz que é preciso desbanir antes e leva
 * ao membro. Nada é apagado: dá para adicionar a pessoa de novo depois.
 */
export function BlacklistRemoveDialog({
  entry,
  returnFocusSelector,
  onClose,
  onRemoved,
}: {
  entry: BlacklistEntryView;
  returnFocusSelector: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; status: number; id: number } | null>(null);
  const ids = entry.identifiers.filter((i) => i.active);
  const linked = entry.linkedUser;
  const stillBanned = error?.status === 409 && linked !== null;

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await removeBlacklistEntry(entry.id);
      onRemoved();
    } catch (e) {
      // Recusa (403 protegida, 409 ainda banida): nada mudou, e o diálogo continua aberto com o motivo.
      const status = e instanceof BlacklistApiError ? e.status : 0;
      setError({ text: errorText(e, "Não foi possível tirar a entrada. Tente de novo."), status, id: Date.now() });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        onEscapeKeyDown={(e) => busy && e.preventDefault()}
        onPointerDownOutside={(e) => busy && e.preventDefault()}
        onInteractOutside={(e) => busy && e.preventDefault()}
        onCloseAutoFocus={(e) => {
          const el = document.querySelector<HTMLElement>(returnFocusSelector) ?? document.querySelector<HTMLElement>("[data-blacklist-add]");
          if (!el) return;
          e.preventDefault();
          el.focus();
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-start gap-2">
            <UserX className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">Tirar {entry.displayName} da blacklist?</span>
          </DialogTitle>
          <DialogDescription>
            A entrada sai da lista e deixa de aparecer na busca por padrão. Ela fica no histórico, com quem tirou e quando, e dá para adicionar a pessoa de novo depois.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p className="font-medium">O que sai com ela</p>
          <ul className="list-inside list-disc text-muted-foreground">
            <li>
              {ids.length} {ids.length === 1 ? "identificador" : "identificadores"}, que deixam de casar com a pessoa
            </li>
            <li>O texto do mural. O mural ainda não está ligado, então nada foi publicado.</li>
          </ul>
          {ids.length > 0 && <p className="text-xs text-muted-foreground break-words">{ids.map((i) => `${identifierLabel(i.kind)}: ${i.value}`).join("; ")}</p>}
        </div>

        {error && (
          <ErrorNotice text={error.text} id={error.id} />
        )}

        {stillBanned && linked && (
          <div className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              <span>Desbana {linked.name} antes. Esta entrada só sai da lista depois que a pessoa estiver desbanida.</span>
            </p>
            <Button asChild variant="outline" className="press min-h-11 shrink-0 md:h-9 md:min-h-9">
              <Link to={`/admin/membros?busca=${encodeURIComponent(linked.name)}`}>
                <ExternalLink />
                Abrir {linked.name} em Membros
              </Link>
            </Button>
          </div>
        )}

        <DialogFooter className="flex-col sm:flex-row-reverse sm:justify-start">
          <Button variant="destructive" className="press h-auto min-h-11 py-2 sm:h-9 sm:min-h-0 sm:py-0" disabled={busy} onClick={() => void remove()} data-initial-focus>
            {busy ? <Loader2 className="animate-spin" /> : <UserX />}
            {busy ? "Tirando…" : "Tirar da blacklist"}
          </Button>
          <Button variant="ghost" className="h-auto min-h-11 py-2 sm:h-9 sm:min-h-0 sm:py-0" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Motivo da recusa: foco ao aparecer, com `role="alert"`. */
function ErrorNotice({ text, id }: { text: string; id: number }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [id]);
  return (
    <p ref={ref} role="alert" tabIndex={-1} className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <span className="min-w-0">{text}</span>
    </p>
  );
}
