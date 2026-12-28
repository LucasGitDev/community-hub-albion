import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CalendarClock, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { describeLedgerAuthor, LEDGER_ENTRY_KIND_LABELS, CURRENCY_LABELS, type MemberLedgerEntryDto } from "@albion-hub/shared";
import { fetchGuildLedgerEntry, type GuildLedgerRowView } from "@/api/guild-ledger";
import { errorText } from "@/api/http";
import { Amount, EmptyState } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";

/**
 * Detalhe de um lançamento que não está na lista (TASK-099, AC#4). Abre quando o estorno aponta para um
 * original fora da página carregada: em vez de nada acontecer, a staff vê os dados dele aqui. Os links
 * "ver original" / "ver estorno" continuam funcionando dentro do detalhe.
 */
export function GuildLedgerEntryDialog({ entryId, onClose, onOpenEntry }: { entryId: string | null; onClose: () => void; onOpenEntry: (id: string) => void }) {
  return (
    <Dialog open={entryId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">{entryId && <EntryDetail key={entryId} id={entryId} onOpenEntry={onOpenEntry} />}</DialogContent>
    </Dialog>
  );
}

function EntryDetail({ id, onOpenEntry }: { id: string; onOpenEntry: (id: string) => void }) {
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
      <DialogHeader className="text-left">
        <DialogTitle className="flex items-center gap-2">
          <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
          Lançamento
        </DialogTitle>
        <DialogDescription>Os dados deste lançamento, mesmo fora da lista carregada.</DialogDescription>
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
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" aria-busy>
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Abrindo lançamento…
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ) : (
        <EntryFields entry={entry} onOpenEntry={onOpenEntry} />
      )}
    </>
  );
}

function EntryFields({ entry, onOpenEntry }: { entry: GuildLedgerRowView; onOpenEntry: (id: string) => void }) {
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
            <Link className="font-medium underline-offset-4 hover:underline" to={`/staff/eventos?evento=${entry.event.id}`}>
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
        // Mesmas palavras da lista: "Estorno · ver original" e "Estornado · ver estorno".
        <p className="text-sm">
          {entry.reversalOf && (
            <>
              Estorno ·{" "}
              <button type="button" className="press font-medium underline-offset-4 hover:underline" onClick={() => onOpenEntry(entry.reversalOf!)}>
                ver original
              </button>
            </>
          )}
          {entry.reversedBy && (
            <>
              Estornado ·{" "}
              <button type="button" className="press font-medium underline-offset-4 hover:underline" onClick={() => onOpenEntry(entry.reversedBy!)}>
                ver estorno
              </button>
            </>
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
