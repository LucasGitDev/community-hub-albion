import { AlertTriangle, LoaderCircle, PackageCheck, RotateCcw, Undo2, Wallet } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import type { LootSplitDto, LootSplitReversalPreviewDto } from "@albion-hub/shared";
import { errorText } from "@/api/http";
import * as splitsApi from "@/api/splits";
import { useCurrentUser } from "@/auth/AuthProvider";
import { Amount, Pill } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { groupTotals, isPaidInGame, peopleText, recipientsOf, type Recipient } from "@albion-hub/shared";
import { cn } from "@/lib/utils";

/**
 * Quem recebeu numa leva confirmada (TASK-097): pago no jogo ou na carteira, por quem e quando, e os
 * totais de cada grupo. Staff e admin marcam uma, várias ou todas e desfazem o "pago no jogo"; o caller
 * só lê. Ninguém marca como pago depois da confirmação (SP4).
 *
 * `readOnly` (TASK-103, página de levas): mostra o mesmo conteúdo sem nenhuma ação, mesmo para a staff. Quem
 * desfaz fica na aba Acerto do evento, e o rodapé aponta para lá.
 */
export function SplitPayments({ eventId, split, index, onChanged, readOnly = false }: { eventId: string; split: LootSplitDto; index: number; onChanged: () => void; readOnly?: boolean }) {
  const { ability } = useCurrentUser();
  const canUndo = !readOnly && ability.can("manage", "LootSplit");
  const recipients = recipientsOf(split);
  // Leva estornada (TASK-098): os valores deixam de valer, então não aparecem como totais de quem recebeu.
  const reversed = split.reversal !== null;
  const paid = recipients.filter(isPaidInGame);
  const inGame = groupTotals(paid);
  const inWallet = groupTotals(recipients.filter((r) => !isPaidInGame(r)));
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  // Só o que ainda está pago: depois de recarregar, o que já foi desfeito sai da seleção sozinho.
  const selected = paid.filter((r) => picked.has(r.key));
  const allSelected = paid.length > 0 && selected.length === paid.length;
  const headingId = useId();
  const hintId = useId();

  const toggle = (key: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (recipients.length === 0)
    return <p className="rounded-xl border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">Ninguém recebeu prata nesta leva.</p>;

  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-xl border">
      <h4 id={headingId} className="sr-only">
        Quem recebeu na leva {index}
      </h4>
      {reversed ? (
        <p className="border-b px-3 py-2.5 text-sm text-muted-foreground">Leva estornada: os valores abaixo não valem mais.</p>
      ) : (
        <dl className="grid grid-cols-2 divide-x border-b">
          <Total icon={<PackageCheck className="size-4 text-success" aria-hidden />} label="Pago no jogo" totals={inGame} />
          <Total icon={<Wallet className="size-4 text-muted-foreground" aria-hidden />} label="Na carteira" totals={inWallet} />
        </dl>
      )}

      {canUndo && paid.length > 0 && (
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
          <label className="flex cursor-pointer items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = selected.length > 0 && !allSelected;
              }}
              onChange={() => setPicked(new Set(allSelected ? [] : paid.map((r) => r.key)))}
            />
            Selecionar todos os pagos
          </label>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {selected.length === 0 && (
              <span id={hintId} className="text-xs text-muted-foreground">
                Marque quem não recebeu para desfazer.
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              className="max-sm:min-h-11"
              disabled={selected.length === 0}
              aria-describedby={selected.length === 0 ? hintId : undefined}
              onClick={() => setConfirming(true)}
            >
              <Undo2 />
              Desfazer pago no jogo{selected.length > 0 && <span className="num"> ({selected.length})</span>}
            </Button>
          </div>
        </div>
      )}

      <ul className="divide-y text-sm">
        {recipients.map((r) => {
          const selectable = canUndo && isPaidInGame(r);
          const Row = selectable ? "label" : "div";
          return (
            <li key={r.key}>
              <Row className={cn("flex items-start gap-3 px-3 py-2.5", selectable && "cursor-pointer transition-colors duration-150 hover:bg-muted/60 has-focus-visible:bg-muted/60")}>
                {selectable ? (
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={picked.has(r.key)}
                    onChange={() => toggle(r.key)}
                    aria-label={`Selecionar ${r.nick}${r.ownerCut ? ", taxa e sobra" : ""}`}
                  />
                ) : (
                  // Segura a coluna: os nomes continuam alinhados entre quem tem e quem não tem caixa.
                  canUndo && paid.length > 0 && <span className="size-4 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.nick}</span>
                    {r.ownerCut && <span className="text-xs text-muted-foreground">taxa e sobra</span>}
                    {isPaidInGame(r) ? (
                      <Pill tone="success" icon={<PackageCheck aria-hidden />}>
                        pago no jogo
                      </Pill>
                    ) : reversed ? (
                      <Pill tone="neutral" icon={<RotateCcw aria-hidden />}>
                        estornado
                      </Pill>
                    ) : (
                      <Pill tone="neutral" icon={r.payment ? <Undo2 aria-hidden /> : <Wallet aria-hidden />}>
                        {r.payment ? "desfeito, na carteira" : "na carteira"}
                      </Pill>
                    )}
                  </span>
                  <History recipient={r} />
                </span>
                <Amount currency="silver" value={r.amount} className={cn("shrink-0 font-semibold", reversed && !isPaidInGame(r) && "text-muted-foreground line-through")} />
              </Row>
            </li>
          );
        })}
      </ul>

      {!canUndo && paid.length > 0 && (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          {readOnly ? "Para desfazer um pago no jogo, abra o evento e use a aba Acerto." : "Alguém marcado não recebeu no jogo? Peça para a staff desfazer."}
        </p>
      )}

      {confirming && (
        <UndoDialog
          eventId={eventId}
          splitId={split.id}
          selected={selected}
          onClose={() => setConfirming(false)}
          onDone={() => {
            setConfirming(false);
            setPicked(new Set());
            onChanged();
          }}
        />
      )}
    </section>
  );
}

function Total({ icon, label, totals }: { icon: React.ReactNode; label: string; totals: { silver: bigint; people: number } }) {
  return (
    <div className="px-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
      </dt>
      <dd>
        <Amount currency="silver" value={totals.silver} className="text-lg font-semibold" />
        <span className="num block text-xs text-muted-foreground">{peopleText(totals.people)}</span>
      </dd>
    </div>
  );
}

/** Quem marcou e quando; no desfeito, também quem desfez e o motivo. */
function History({ recipient: { payment } }: { recipient: Recipient }) {
  if (!payment) return null;
  return (
    <span className="num block text-xs text-muted-foreground">
      marcado por {payment.markedByNick ?? "conta removida"} em {formatDateTime(payment.markedAt)}
      {payment.reversal && (
        <span className="block break-words text-foreground">
          desfeito por {payment.reversal.byNick ?? "conta removida"} em {formatDateTime(payment.reversal.at)}: {payment.reversal.reason}
        </span>
      )}
    </span>
  );
}

function UndoDialog({
  eventId,
  splitId,
  selected,
  onClose,
  onDone,
}: {
  eventId: string;
  splitId: string;
  selected: Recipient[];
  onClose: () => void;
  onDone: () => void;
}) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const totals = groupTotals(selected);
  const ready = reason.trim().length >= 3;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const { reversed } = await splitsApi.reversePaidInGame(
        eventId,
        splitId,
        selected.map((r) => r.payment!.withdrawalId),
        reason.trim(),
      );
      if (reversed === 0) toast.info("Já estava desfeito", { description: "Outra pessoa da staff desfez antes. Nada foi creditado de novo." });
      else toast.success("Pago no jogo desfeito", { description: "A prata voltou para a carteira e já pode ser pedida em saque." });
      onDone();
    } catch (e) {
      setError(errorText(e, "Não foi possível desfazer. Nada mudou."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Desfazer o pago no jogo?</DialogTitle>
            <DialogDescription>A prata volta para a carteira de quem está na lista e fica liberada para saque. Nada é apagado: o extrato ganha um estorno.</DialogDescription>
          </DialogHeader>

          <div className="overflow-hidden rounded-xl border text-sm">
            <ul className="max-h-48 divide-y overflow-y-auto">
              {selected.map((r) => (
                <li key={r.key} className="flex items-baseline justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 break-words">
                    {r.nick}
                    {r.ownerCut && <span className="text-xs text-muted-foreground"> taxa e sobra</span>}
                  </span>
                  <Amount currency="silver" value={r.amount} className="shrink-0 font-semibold" />
                </li>
              ))}
            </ul>
            <p className="flex items-baseline justify-between gap-3 border-t bg-muted/60 px-3 py-2 font-semibold">
              <span className="num">Volta para {peopleText(totals.people)}</span>
              <Amount currency="silver" value={totals.silver} />
            </p>
          </div>

          <div>
            <Label htmlFor={reasonId}>Motivo (obrigatório)</Label>
            <Textarea
              id={reasonId}
              autoFocus
              value={reason}
              maxLength={300}
              rows={2}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex: não recebeu a prata no banco"
              className="mt-1.5 min-h-16"
            />
            <p className="mt-1 text-xs text-muted-foreground">Aparece no extrato de cada um. Mínimo de 3 letras.</p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" className="max-sm:min-h-11" disabled={busy || !ready} aria-busy={busy}>
              {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Undo2 />}
              {busy ? "Desfazendo…" : "Desfazer e devolver"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Estorno da leva inteira (TASK-098, AC#5). Abre com a prévia do servidor, então quem confirma vê por pessoa o
 * que sai, o que volta do pago no jogo e o saldo depois, antes de gravar. Quem fica devendo aparece em aviso.
 */
export function ReverseSplitDialog({ eventId, splitId, index, onClose, onDone }: { eventId: string; splitId: string; index: number; onClose: () => void; onDone: () => void }) {
  const reasonId = useId();
  const [preview, setPreview] = useState<LootSplitReversalPreviewDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    splitsApi
      .fetchReversalPreview(eventId, splitId)
      .then((data) => {
        if (alive) setPreview(data);
      })
      .catch((e: unknown) => {
        if (alive) setLoadError(errorText(e, "Não foi possível carregar a prévia. Nada mudou."));
      });
    return () => {
      alive = false;
    };
  }, [eventId, splitId, attempt]);

  const people = preview?.people ?? [];
  const total = preview ? BigInt(preview.totalCreditSilver) : 0n;
  const returned = preview ? BigInt(preview.totalPaidInGameSilver) : 0n;
  // O que de fato sai das carteiras: o crédito menos o pago no jogo que volta (já estava fora da carteira).
  const net = total - returned;
  // Sem `wallets:view` a prévia não traz saldo (null): o diálogo fica sem a coluna e troca os avisos de saldo por um que diz isso.
  const withBalances = people.every((p) => p.balanceAfterSilver !== null);
  const behind = withBalances ? people.filter((p) => BigInt(p.balanceAfterSilver ?? 0) < 0n) : [];
  // Saque pendente reserva prata da carteira, mas a aprovação não reconfere saldo: se o estorno deixa menos
  // do que a fila pede, a prata sai sem lastro. Não cancelamos nada aqui; a staff recusa o pedido.
  const queued = withBalances ? people.filter((p) => BigInt(p.pendingWithdrawalSilver ?? 0) > 0n && BigInt(p.balanceAfterSilver ?? 0) - BigInt(p.pendingWithdrawalSilver ?? 0) < 0n) : [];
  const ready = preview !== null && reason.trim().length >= 3;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await splitsApi.reverseSplit(eventId, splitId, reason.trim());
      toast.success("Leva estornada", { description: "A prata saiu da carteira de quem estava na lista. Nada foi apagado." });
      onDone();
    } catch (e) {
      setError(errorText(e, "Não foi possível estornar. Nada mudou."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(e) => {
          // Foco no conteúdo, sem rolar: o diálogo abre no topo, com título e prévia à vista, e não salta quando a prévia chega.
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
      >
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Estornar a leva {index} inteira?</DialogTitle>
            <DialogDescription>
              A leva deixa de valer. A prata sai da carteira de todos, nada é apagado, e dá para montar outra leva.
            </DialogDescription>
          </DialogHeader>

          {!preview && !loadError && (
            <div className="space-y-2" aria-busy="true">
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                Calculando quem perde o quê…
              </p>
              <Skeleton className="h-20 w-full" />
            </div>
          )}

          {loadError && (
            <div role="alert" className="space-y-2 text-sm">
              <p className="text-destructive">{loadError}</p>
              <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" onClick={() => {
                  setLoadError(null);
                  setAttempt((n) => n + 1);
                }}>
                Tentar de novo
              </Button>
            </div>
          )}

          {preview && (
            <>
              <div className="space-y-0.5">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="num font-semibold">{peopleText(people.length)}</span>
                  <span className="text-muted-foreground">perdem</span>
                  <Amount currency="silver" value={net} className="text-base font-semibold" />
                </p>
                {returned > 0n && (
                  <p className="text-xs text-muted-foreground">
                    Leva de <Amount currency="silver" value={total} className="inline" />; <Amount currency="silver" value={returned} className="inline" /> tinham sido pagos no jogo e também são desfeitos.
                  </p>
                )}
              </div>

              <div className="overflow-hidden rounded-xl border text-sm">
                <ul className="max-h-48 divide-y overflow-y-auto">
                  {people.map((p) => {
                    const after = p.balanceAfterSilver === null ? null : BigInt(p.balanceAfterSilver);
                    return (
                      <li key={p.userId} className="flex items-start justify-between gap-3 px-3 py-2">
                        <span className="min-w-0 space-y-0.5">
                          <span className="block font-medium break-words [overflow-wrap:anywhere]">{p.nick ?? "Sem nome"}</span>
                          <span className="num block text-xs text-muted-foreground">
                            sai <Amount currency="silver" value={BigInt(p.creditSilver)} className="inline" />
                            {BigInt(p.paidInGameSilver) > 0n && (
                              <>
                                {" "}
                                · volta <Amount currency="silver" value={BigInt(p.paidInGameSilver)} className="inline" /> do pago no jogo
                              </>
                            )}
                          </span>
                        </span>
                        {after !== null && (
                          <span className="shrink-0 text-right">
                            <span className="block text-xs text-muted-foreground">saldo depois</span>
                            <Amount currency="silver" value={after} signed={after !== 0n} className={cn("font-semibold", after < 0n && "text-destructive")} />
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>

              {!withBalances && (
                <div role="note" className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2.5 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">Você não vê o saldo destas pessoas</p>
                    <p>O estorno pode deixar alguém devendo, ou com saque na fila sem prata para cobrir. Antes de estornar, peça a quem tem a permissão Ver carteiras para conferir.</p>
                  </div>
                </div>
              )}

              {behind.length > 0 && (
                <div role="note" className="flex max-h-40 items-start gap-2 overflow-y-auto rounded-xl border border-warning/35 bg-warning/10 px-3 py-2.5 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">Vão ficar devendo:</p>
                    <ul className="space-y-0.5">
                      {behind.map((p) => (
                        <li key={p.userId} className="break-words [overflow-wrap:anywhere]">
                          {p.nick ?? "Sem nome"} fica devendo <Amount currency="silver" value={-BigInt(p.balanceAfterSilver ?? 0)} className="inline font-semibold" /> — o saldo não cobre esta leva.
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {queued.length > 0 && (
                <div role="note" className="flex max-h-40 items-start gap-2 overflow-y-auto rounded-xl border border-warning/35 bg-warning/10 px-3 py-2.5 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">Saque na fila:</p>
                    <ul className="space-y-0.5">
                      {queued.map((p) => (
                        <li key={p.userId} className="break-words [overflow-wrap:anywhere]">
                          {p.nick ?? "Sem nome"} tem saque de <Amount currency="silver" value={BigInt(p.pendingWithdrawalSilver ?? 0)} className="inline font-semibold" /> na fila. Recuse o pedido, senão a prata sai sem saldo.
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div>
                <Label htmlFor={reasonId}>Motivo (obrigatório)</Label>
                <Textarea
                  id={reasonId}
                  value={reason}
                  maxLength={500}
                  rows={2}
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ex: loot contado errado, a leva foi duplicada"
                  className="mt-1.5 min-h-16"
                />
                <p className="mt-1 text-xs text-muted-foreground">Fica no extrato de cada um e na timeline. Mínimo de 3 letras.</p>
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" variant="destructive" className="max-sm:min-h-11" disabled={busy || !ready} aria-busy={busy}>
              {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <RotateCcw />}
              {busy ? "Estornando…" : "Estornar leva"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
