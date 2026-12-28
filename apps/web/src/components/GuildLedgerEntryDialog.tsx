import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { ArrowLeft, CalendarClock, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { describeLedgerAuthor, LEDGER_ENTRY_KIND_LABELS, CURRENCY_LABELS, type MemberLedgerEntryDto } from "@albion-hub/shared";
import { fetchGuildLedgerEntry, type GuildLedgerRowView } from "@/api/guild-ledger";
import { errorText } from "@/api/http";
import { Amount, EmptyState } from "@/components/display";
import { INLINE_LINK } from "@/components/ledger";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";

/**
 * Detalhe de um lançamento (TASK-099). Abre pelo "ver detalhes" da linha, pelo texto cortado e pelo original
 * de um estorno que não está na lista. Dentro do diálogo, "ver original" / "ver estorno" trocam o lançamento
 * mostrado e o "Voltar" devolve ao anterior, sem fechar.
 */
export function GuildLedgerEntryDialog({ entryId, onClose, returnFocusRef }: { entryId: string | null; onClose: () => void; returnFocusRef: RefObject<HTMLElement | null> }) {
  return (
    <Dialog open={entryId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        // Sem Dialog.Trigger o Radix não sabe quem abriu e largaria o foco no body. Devolvemos ao botão que abriu.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusRef.current?.focus();
        }}
      >
        {entryId && <EntryNavigator key={entryId} firstId={entryId} />}
      </DialogContent>
    </Dialog>
  );
}

/** Pilha de navegação do diálogo. A `key` por lançamento inicial zera a pilha quando o diálogo abre de novo. */
function EntryNavigator({ firstId }: { firstId: string }) {
  const [currentId, setCurrentId] = useState(firstId);
  const [trail, setTrail] = useState<string[]>([]);

  function go(id: string) {
    setTrail((previous) => [...previous, currentId]);
    setCurrentId(id);
  }

  function back() {
    const previous = trail[trail.length - 1];
    if (!previous) return;
    setTrail((items) => items.slice(0, -1));
    setCurrentId(previous);
  }

  return <EntryDetail key={currentId} id={currentId} onGo={go} onBack={trail.length > 0 ? back : undefined} />;
}

function EntryDetail({ id, onGo, onBack }: { id: string; onGo: (id: string) => void; onBack?: () => void }) {
  const [entry, setEntry] = useState<GuildLedgerRowView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchGuildLedgerEntry(id, controller.signal)
      .then((found) => {
        if (found) setEntry(found);
        else setNotFound(true);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(errorText(e, "Não foi possível abrir este lançamento."));
      });
    return () => controller.abort();
  }, [id, attempt]);

  return (
    <>
      {onBack && (
        <div>
          <Button type="button" variant="ghost" size="sm" className="press -ml-2 min-h-11 md:min-h-8" onClick={onBack}>
            <ArrowLeft />
            Voltar
          </Button>
        </div>
      )}
      <DialogHeader className="text-left">
        <DialogTitle className="flex items-center gap-2">
          <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
          Lançamento
        </DialogTitle>
        <DialogDescription>Dados completos deste lançamento.</DialogDescription>
      </DialogHeader>

      {error ? (
        <div className="space-y-3">
          <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <TriangleAlert className="mt-px size-4 shrink-0" aria-hidden />
            {error}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="press min-h-11"
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            <RotateCcw />
            Tentar de novo
          </Button>
        </div>
      ) : notFound ? (
        <EmptyState icon={<CalendarClock />} title="Lançamento não encontrado." description="O link pode estar errado. Lançamentos nunca são apagados." />
      ) : !entry ? (
        <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground" aria-busy>
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          Abrindo lançamento…
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ) : (
        <EntryFields entry={entry} onGo={onGo} />
      )}
    </>
  );
}

function EntryFields({ entry, onGo }: { entry: GuildLedgerRowView; onGo: (id: string) => void }) {
  const author = describeLedgerAuthor({ ...entry, amount: "0", author: entry.author } as MemberLedgerEntryDto);
  return (
    <div className="space-y-4">
      <div>
        <Amount value={entry.amount} currency={entry.currency} signed className="text-2xl font-semibold" />
        <p className="mt-1 text-sm text-muted-foreground">
          {CURRENCY_LABELS[entry.currency]} · {LEDGER_ENTRY_KIND_LABELS[entry.kind]}
        </p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <Field label="Pessoa">{entry.person.name}</Field>
        <Field label="Data">{formatDateTime(entry.createdAt)}</Field>
        <Field label="Evento">
          {entry.event ? (
            <Link className={cn("font-medium", INLINE_LINK)} to={`/staff/eventos?evento=${entry.event.id}`}>
              {entry.event.name}
            </Link>
          ) : (
            "—"
          )}
        </Field>
        <Field label="Autor">{author}</Field>
        <Field label="Descrição">{entry.memo ?? "Sem descrição"}</Field>
      </dl>
      {(entry.reversalOf || entry.reversedBy) && (
        // Mesmas palavras da lista. Os dois vínculos juntam com " · " só quando existem os dois.
        <p className="text-sm">
          {entry.reversalOf && (
            <span>
              Estorno · <button type="button" className={cn("press font-medium", INLINE_LINK)} onClick={() => onGo(entry.reversalOf!)}>ver original</button>
            </span>
          )}
          {entry.reversalOf && entry.reversedBy && " · "}
          {entry.reversedBy && (
            <span>
              Estornado · <button type="button" className={cn("press font-medium", INLINE_LINK)} onClick={() => onGo(entry.reversedBy!)}>ver estorno</button>
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}
