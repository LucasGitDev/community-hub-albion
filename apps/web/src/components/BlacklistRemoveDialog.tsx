import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw, ShieldCheck, TriangleAlert, UserX } from "lucide-react";
import { Link } from "react-router";
import type { BlacklistEntryView } from "@albion-hub/shared";
import { BlacklistApiError, fetchBlacklistEntry, removeBlacklistEntry } from "@/api/blacklist";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { identifierLabel, muralRemoveHint } from "@/lib/blacklist";
import { useBlacklistMural } from "@/lib/use-blacklist-mural";

/**
 * Tirar uma entrada da blacklist (TASK-114.02, BL8). Confirma o que vai acontecer: a entrada sai da lista e fica no
 * histórico. A API responde 409 para dois casos (já tirada, e pessoa ainda banida) e só a mensagem os separa. Por
 * isso, depois de um 409, o diálogo relê a entrada: se ela saiu, diz isso; se continua ativa, o 409 é de banimento
 * e o bloco de desbanir aparece. Nada é apagado: dá para adicionar a pessoa de novo depois.
 */
export function BlacklistRemoveDialog({
  entry,
  returnFocusSelector,
  onClose,
  onRemoved,
  onAlreadyRemoved,
}: {
  entry: BlacklistEntryView;
  returnFocusSelector: string;
  onClose: () => void;
  onRemoved: () => void;
  /** Outra pessoa já tirou esta entrada: fecha e atualiza a lista. */
  onAlreadyRemoved: () => void;
}) {
  const muralStatus = useBlacklistMural();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; id: number; kind: "error" | "removed" | "banned" } | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const ids = entry.identifiers.filter((i) => i.active);
  const linked = entry.linkedUser;
  const muralText = entry.publicText?.trim() ?? "";

  async function remove() {
    setBusy(true);
    setNote(null);
    try {
      await removeBlacklistEntry(entry.id);
      onRemoved();
    } catch (e) {
      if (e instanceof BlacklistApiError && e.status === 409) {
        // 409: ou já tirada, ou pessoa banida. Relê a entrada para saber qual, sem comparar a mensagem.
        const kind = await classify(entry.id, linked !== null);
        setNote({ text: kind === "removed" ? "Essa entrada já foi tirada da blacklist." : errorText(e, "Não foi possível tirar a entrada."), id: Date.now(), kind });
      } else {
        setNote({ text: errorText(e, "Não foi possível tirar a entrada. Tente de novo."), id: Date.now(), kind: "error" });
      }
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-lg"
        onEscapeKeyDown={(e) => busy && e.preventDefault()}
        onPointerDownOutside={(e) => busy && e.preventDefault()}
        onInteractOutside={(e) => busy && e.preventDefault()}
        onOpenAutoFocus={(e) => {
          // Foco inicial em Voltar: a ação destrutiva não recebe foco por padrão.
          e.preventDefault();
          backRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          const el = document.querySelector<HTMLElement>(returnFocusSelector) ?? document.querySelector<HTMLElement>("[data-blacklist-add]");
          if (!el) return;
          e.preventDefault();
          el.focus();
        }}
      >
        <DialogHeader className="min-w-0 pr-8 text-left">
          <DialogTitle className="flex min-w-0 items-start gap-2 px-0 pr-8">
            <UserX className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">Tirar {entry.displayName} da blacklist?</span>
          </DialogTitle>
          <DialogDescription>
            A entrada sai da lista e deixa de aparecer na busca por padrão. Ela fica no histórico, com quem tirou e quando, e dá para adicionar a pessoa de novo depois.
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p className="font-medium">O que sai com ela</p>
          <ul className="list-inside list-disc text-muted-foreground">
            <li>
              {ids.length === 1 ? "1 identificador deixa" : `${ids.length} identificadores deixam`} de casar com a pessoa
            </li>
            {muralText !== "" && <li>{muralRemoveHint(muralStatus)}</li>}
          </ul>
          {ids.length > 0 && (
            <p className="text-xs break-words [overflow-wrap:anywhere] text-muted-foreground">
              {ids.map((i) => `${identifierLabel(i.kind)}: ${i.value}`).join("; ")}
            </p>
          )}
        </div>

        {note && <Notice note={note} linkedName={linked?.name ?? null} onClose={onAlreadyRemoved} />}

        <DialogFooter className="flex-col sm:flex-row-reverse sm:justify-start">
          <Button variant="destructive" className="press h-auto min-h-11 py-2 whitespace-normal sm:h-9 sm:min-h-0 sm:py-0" disabled={busy || note?.kind === "removed"} onClick={() => void remove()}>
            {busy ? <Loader2 className="animate-spin" /> : <UserX />}
            {busy ? "Tirando…" : "Tirar da blacklist"}
          </Button>
          <Button ref={backRef} variant="ghost" className="h-auto min-h-11 py-2 sm:h-9 sm:min-h-0 sm:py-0" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Depois de um 409: a entrada saiu da lista (já tirada) ou continua ativa (a pessoa segue banida). */
async function classify(entryId: string, hasLinkedUser: boolean): Promise<"removed" | "banned" | "error"> {
  try {
    const { entry } = await fetchBlacklistEntry(entryId);
    if (!entry.active) return "removed";
    return hasLinkedUser ? "banned" : "error";
  } catch {
    return "error";
  }
}

/**
 * Bloco único de recusa, com foco ao aparecer. Banida: explica e leva a Membros, abaixo do texto. Já tirada: diz isso
 * e oferece fechar e atualizar a lista.
 */
function Notice({
  note,
  linkedName,
  onClose,
}: {
  note: { text: string; id: number; kind: "error" | "removed" | "banned" };
  linkedName: string | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [note.id]);
  return (
    <div ref={ref} role="alert" tabIndex={-1} className={`flex min-w-0 flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring`}>
      <p className="flex min-w-0 items-start gap-2">
        {note.kind === "banned" ? <ShieldCheck className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
        <span className="min-w-0 break-words [overflow-wrap:anywhere]">
          {note.kind === "banned" && linkedName
            ? `Desbana ${linkedName} antes. Esta entrada só sai da lista depois que a pessoa estiver desbanida.`
            : note.text}
        </span>
      </p>
      {note.kind === "banned" && linkedName && (
        <Button asChild variant="outline" className="press h-auto min-h-11 w-full py-2 whitespace-normal sm:w-auto md:h-9 md:min-h-9">
          <Link to={`/admin/membros?busca=${encodeURIComponent(linkedName)}`}>
            <ExternalLink />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">Abrir {linkedName} em Membros</span>
          </Link>
        </Button>
      )}
      {note.kind === "removed" && (
        <Button variant="outline" className="press h-auto min-h-11 w-full py-2 whitespace-normal sm:w-auto md:h-9 md:min-h-9" onClick={onClose}>
          <RefreshCw />
          Fechar e atualizar a lista
        </Button>
      )}
    </div>
  );
}
