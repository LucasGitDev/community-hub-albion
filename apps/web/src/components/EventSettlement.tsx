import {
  canMarkPaidInGame,
  canReadGuildLedger,
  EVENT_TEMPLATE_NAME_MAX,
  feeBreakdown,
  feeFromDto,
  formatEventFee,
  formatPresence,
  formatShare,
  formatAmount,
  isPaidInGame,
  parsePercentBp,
  parseAmount,
  peopleText,
  recipientsOf,
  type EventDto,
  type EventFee,
  type LootSplitDto,
  type SplitPresenceDto,
} from "@albion-hub/shared";
import { AlertTriangle, Archive, Calculator, Check, ChevronRight, Coins, Crown, LoaderCircle, Lock, Pencil, RotateCcw, Save, Timer, Users } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import * as eventsApi from "@/api/events";
import { errorText } from "@/api/http";
import * as splitsApi from "@/api/splits";
import { useCurrentUser } from "@/auth/AuthProvider";
import { Link } from "react-router";
import { EventBuffunfaStep } from "@/components/EventBuffunfa";
import { Amount } from "@/components/display";
import { INLINE_LINK } from "@/components/ledger";
import { Step } from "@/components/settlement-step";
import { ReverseSplitDialog, SplitPayments } from "@/components/SplitPayments";
import { Pill } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import {
  confirmBlockedReason,
  eventFee,
  feePreviewText,
  isSettlementOpen,
  presenceSum,
  presenceSumText,
  rowsFromPresence,
  rowsFromSplit,
  settlementTotals,
  withAmounts,
  withShares,
  type SettlementRow,
} from "@/lib/settlement";
import { cn } from "@/lib/utils";

/**
 * Acerto do evento finalizado (TASK-029): dados, taxa e loot split, na ordem da decisão.
 *
 * Mora dentro do painel de detalhe do evento e não numa rota própria porque quem acabou de finalizar
 * já está aqui, com a lista de quem jogou na tela. A ordem de cima para baixo é a ordem em que o
 * caller decide: arruma o que ficou errado, define quanto fica retido e só então divide o resto —
 * mexer na taxa depois de olhar os percentuais mudaria todas as linhas de uma vez.
 *
 * Nada aqui recalcula prata por conta própria: as contas vêm de `lib/settlement`, que usa as mesmas
 * funções do servidor. O número conferido na tela é o número creditado no ledger.
 */

interface SettlementData {
  present: SplitPresenceDto[];
  splits: LootSplitDto[];
}

export function EventSettlement({ event, onChanged, onDraftChange }: { event: EventDto; onChanged: () => void; onDraftChange: (hasDraft: boolean) => void }) {
  const { ability } = useCurrentUser();
  const [data, setData] = useState<SettlementData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  /**
   * O total da leva mora aqui, e não dentro do passo 3, porque a frase da taxa (passo 2) é feita dele:
   * é digitando o total que o caller descobre quanto a taxa retém de verdade.
   */
  const [totalText, setTotalText] = useState("");
  const open = isSettlementOpen(event);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    Promise.all([splitsApi.fetchEventPresence(event.id), splitsApi.fetchEventSplits(event.id)])
      .then(([presence, splits]) => {
        if (!alive) return;
        setError(null);
        setData({ present: presence.present, splits: splits.splits });
        // Avisa o painel de fora na mesma resposta que trouxe o dado: é ele que desliga o arquivamento (AC#10).
        onDraftChange(splits.splits.some((s) => s.status === "draft"));
      })
      .catch((e: unknown) => alive && setError(errorText(e, "Erro ao carregar o acerto do evento.")));
    return () => {
      alive = false;
    };
  }, [event.id, nonce, onDraftChange]);

  const draft = data?.splits.find((s) => s.status === "draft") ?? null;

  if (error && !data)
    return (
      <div role="alert" className="px-4 py-6 text-sm">
        <p className="text-destructive">{error}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={reload}>
          Tentar de novo
        </Button>
      </div>
    );

  if (!data)
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-24 w-full" aria-label="Carregando o acerto…" />
        <Skeleton className="h-40 w-full" />
      </div>
    );

  const confirmed = data.splits.filter((s) => s.status === "confirmed");

  return (
    <div className="divide-y">
      {/* TASK-099: o extrato geral mostra o que este evento gerou. Só para quem lê qualquer carteira. */}
      {/* TASK-103: as levas deste evento na página de levas. Quem lê as levas (staff, admin e caller do evento). */}
      {(canReadGuildLedger(ability) || ability.can("read", "LootSplit")) && (
        <div className="flex flex-wrap justify-end gap-x-5 px-4 py-2">
          {canReadGuildLedger(ability) && (
            <Link to={`/staff/extrato?eventId=${event.id}`} className={cn("press inline-flex min-h-11 items-center text-sm font-medium md:min-h-8", INLINE_LINK)}>
              Ver lançamentos deste evento
            </Link>
          )}
          {ability.can("read", "LootSplit") && (
            <Link to={`/staff/splits?eventId=${event.id}`} className={cn("press inline-flex min-h-11 items-center text-sm font-medium md:min-h-8", INLINE_LINK)}>
              Ver levas deste evento
            </Link>
          )}
        </div>
      )}
      <EventDetailsStep event={event} open={open} onChanged={onChanged} />
      <FeeStep
        event={event}
        open={open && draft === null}
        hasDraft={draft !== null}
        total={draft ? BigInt(draft.totalSilver) : (parseAmount(totalText, "silver") ?? 0n)}
        onChanged={onChanged}
      />
      <SplitStep
        event={event}
        open={open}
        present={data.present}
        draft={draft}
        confirmed={confirmed}
        totalText={totalText}
        onTotalText={setTotalText}
        onConfirmed={() => setTotalText("")}
        onChanged={() => {
          reload();
          onChanged();
        }}
      />
      {/* Passo 4 e não 1: a Buffunfa é prêmio de comparecimento, e quem acabou de finalizar está
          aqui para dividir o loot primeiro. O valor por role só precisa estar certo no fechamento. */}
      <EventBuffunfaStep event={event} n={4} open={open} onChanged={onChanged} />
    </div>
  );
}

/* ----------------------------------------------------------------- passo 1 */

/** Correção dos dados, discreta de propósito: é conserto, não criação (AC#2). */
function EventDetailsStep({ event, open, onChanged }: { event: EventDto; open: boolean; onChanged: () => void }) {
  const ids = { name: useId(), description: useId() };
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(event.name);
  const [description, setDescription] = useState(event.description ?? "");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const updated = await eventsApi.updateEvent(event.id, { name: name.trim(), description: description.trim() || null });
      toast.success("Dados do evento salvos", { description: updated.name });
      setEditing(false);
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível salvar os dados do evento."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Step
      n={1}
      title="Dados do evento"
      hint={open ? "O nome e a observação ainda podem ser corrigidos; o resto é o registro do que aconteceu." : "Arquivado: os dados não mudam mais."}
      action={
        open && !editing ? (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <Pencil />
            Corrigir
          </Button>
        ) : null
      }
    >
      {editing ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div>
            <Label htmlFor={ids.name}>Nome do evento</Label>
            <Input id={ids.name} autoFocus value={name} maxLength={EVENT_TEMPLATE_NAME_MAX} onChange={(e) => setName(e.target.value)} className="mt-1.5" />
          </div>
          <div>
            <Label htmlFor={ids.description}>Observações</Label>
            <Textarea id={ids.description} value={description} rows={2} onChange={(e) => setDescription(e.target.value)} className="mt-1.5 min-h-16" />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || name.trim() === ""}>
              <Save />
              Salvar dados
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setName(event.name);
                setDescription(event.description ?? "");
                setEditing(false);
              }}
            >
              Descartar
            </Button>
          </div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[8rem_1fr]">
          <dt className="text-sm text-muted-foreground">Nome</dt>
          <dd className="font-medium">{event.name}</dd>
          <dt className="text-sm text-muted-foreground">Observações</dt>
          <dd className={cn(event.description ? "" : "text-muted-foreground")}>{event.description ?? "sem observações"}</dd>
          <dt className="text-sm text-muted-foreground">Fim do evento</dt>
          <dd className="num">{event.finishedAt ? formatDateTime(event.finishedAt) : "—"}</dd>
        </dl>
      )}
    </Step>
  );
}

/* ----------------------------------------------------------------- passo 2 */

/**
 * Taxa do evento (AC#3, doc-005): percentual ou valor fixo, sem teto, retirada **antes** da divisão,
 * com o retido indo para o caller/dono. A frase embaixo do campo é o feedback — ela diz os três
 * números que importam (retém, para quem, sobra) enquanto o caller digita, em vez de um preview
 * separado que ele teria que ir procurar.
 */
function FeeStep({ event, open, hasDraft, total, onChanged }: { event: EventDto; open: boolean; hasDraft: boolean; total: bigint; onChanged: () => void }) {
  const fieldId = useId();
  const fee = eventFee(event);
  const [type, setType] = useState<EventFee["type"]>(fee.type);
  const [value, setValue] = useState(() => initialFeeText(fee));
  const [busy, setBusy] = useState(false);

  const parsed = type === "percent" ? parsePercentBp(value || "0") : parseAmount(value || "0", "silver");
  const pending: EventFee | null = parsed === null ? null : { type, value: BigInt(parsed) };
  const dirty = pending !== null && (pending.type !== fee.type || pending.value !== fee.value);

  async function save() {
    if (!pending) return;
    setBusy(true);
    try {
      await splitsApi.setEventFee(event.id, { type: pending.type, value: pending.value });
      toast.success(`Taxa do evento: ${formatEventFee(pending)}`, { description: `O valor retido vai para ${event.ownerNick ?? "o caller do evento"}.` });
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível salvar a taxa."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Step
      n={2}
      title="Taxa do evento"
      hint={
        hasDraft
          ? "O rascunho abaixo congelou a taxa que estava valendo. Para trocar a taxa, apague ou confirme o rascunho primeiro."
          : `Retirada antes da divisão; o valor retido vai para ${event.ownerNick ?? "o caller do evento"}, junto com a sobra do arredondamento.`
      }
    >
      {open ? (
        <div className="flex flex-wrap items-end gap-3">
          <div role="group" aria-label="Tipo da taxa" className="flex rounded-lg border p-0.5">
            {(["percent", "fixed"] as const).map((t) => (
              <Button
                key={t}
                type="button"
                size="sm"
                variant={type === t ? "secondary" : "ghost"}
                aria-pressed={type === t}
                onClick={() => {
                  setType(t);
                  setValue("");
                }}
              >
                {t === "percent" ? "Porcentagem" : "Valor fixo"}
              </Button>
            ))}
          </div>
          <div className="min-w-40">
            <Label htmlFor={fieldId}>{type === "percent" ? "Percentual retido" : "Prata retida"}</Label>
            <div className="mt-1.5 flex items-center gap-2">
              <Input
                id={fieldId}
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={type === "percent" ? "10" : "1.000.000"}
                className="num w-40"
                aria-invalid={parsed === null && value.trim() !== ""}
              />
              <span className="text-sm text-muted-foreground">{type === "percent" ? "%" : "de prata"}</span>
            </div>
          </div>
          <Button size="sm" variant="outline" disabled={busy || !dirty} onClick={() => void save()}>
            <Save />
            Salvar taxa
          </Button>
        </div>
      ) : (
        <p className="text-lg font-semibold">{formatEventFee(fee)}</p>
      )}

      {/* O feedback é esta frase, não um preview separado: ela responde a cada tecla do campo acima. */}
      {open && (
        <p
        aria-live="polite"
        className={cn("mt-3 text-sm", pending && feeBreakdown(total, pending).exceedsTotal ? "font-medium text-destructive" : "text-muted-foreground")}
      >
          {feePreviewText(total, pending ?? fee, event.ownerNick ?? "o caller do evento")}
        </p>
      )}

      {parsed === null && value.trim() !== "" && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {type === "percent" ? "Percentual inválido: use de 0 a 100, com até duas casas (ex: 12,5)." : "Valor inválido: use prata inteira (ex: 1.000.000 ou 1,5M)."}
        </p>
      )}
    </Step>
  );
}

const initialFeeText = (fee: EventFee): string => {
  if (fee.value === 0n) return "";
  return fee.type === "percent" ? formatEventFee(fee).replace("%", "") : formatAmount(fee.value, "silver");
};

/* ----------------------------------------------------------------- passo 3 */

function SplitStep({
  event,
  open,
  present,
  draft,
  confirmed,
  totalText,
  onTotalText,
  onConfirmed,
  onChanged,
}: {
  event: EventDto;
  open: boolean;
  present: SplitPresenceDto[];
  draft: LootSplitDto | null;
  confirmed: LootSplitDto[];
  totalText: string;
  onTotalText: (text: string) => void;
  /** O total digitado é da leva que acabou de fechar: a próxima começa em branco. */
  onConfirmed: () => void;
  onChanged: () => void;
}) {
  return (
    <Step
      n={3}
      title="Loot split"
      hint={
        !open
          ? "Arquivado: as levas abaixo são o registro final do que foi dividido."
          : draft
            ? "Ajuste o total e a presença de cada um. A prata é calculada daí — confirmar credita na carteira e não volta atrás."
            : "A presença de cada um já veio medida da call. Ajuste quem precisa e informe o total da leva para dividir."
      }
    >
      <div className="space-y-6">
        {confirmed.map((split, i) => (
          <ConfirmedSplit key={split.id} eventId={event.id} split={split} index={i + 1} ownerNick={event.ownerNick} open={open} onChanged={onChanged} />
        ))}
        {draft ? (
          <DraftEditor
            event={event}
            split={draft}
            present={present}
            open={open}
            onChanged={() => {
              onConfirmed();
              onChanged();
            }}
          />
        ) : (
          <NewSplit event={event} open={open} present={present} hasConfirmed={confirmed.length > 0} text={totalText} onText={onTotalText} onChanged={onChanged} />
        )}
      </div>
    </Step>
  );
}

/**
 * Presença em edição (PE1): **de 0 a 100% por pessoa, independente**.
 *
 * O estado guarda só as pessoas que o caller mexeu, e é essa lista parcial que vai para a API — cada
 * presença é um número sobre uma pessoa, não uma fatia de um bolo fechado, então mexer na de um não
 * reenvia a dos outros. A participação e a prata que a tela mostra saem daqui pelas **mesmas** funções
 * que o servidor usa (`withShares`), então o número conferido é o número creditado.
 */
function usePresenceDraft(eventId: string, base: SettlementRow[], distributable: bigint) {
  const [edits, setEdits] = useState<Record<string, number>>({});
  const changed = base.filter((row) => edits[row.key] !== undefined && edits[row.key] !== row.presenceBp);
  const rows = withAmounts(
    withShares(base.map((row) => ({ ...row, presenceBp: edits[row.key] ?? row.presenceBp }))),
    distributable,
  );

  return {
    rows,
    dirty: changed.length > 0,
    setPresence: (key: string, presenceBp: number) => setEdits((e) => ({ ...e, [key]: presenceBp })),
    reset: () => setEdits({}),
    /** Grava a presença do evento. Sem nada mudado não gasta requisição. */
    save: async (): Promise<void> => {
      if (changed.length === 0) return;
      await splitsApi.setEventPresence(
        eventId,
        changed.map((row) => ({ discordUserId: row.key, presenceBp: edits[row.key]! })),
      );
    },
  };
}

/** Sem rascunho: o campo do total é o CTA, e a presença já medida aparece embaixo, editável. */
function NewSplit({
  event,
  open,
  present,
  hasConfirmed,
  text,
  onText,
  onChanged,
}: {
  event: EventDto;
  open: boolean;
  present: SplitPresenceDto[];
  hasConfirmed: boolean;
  text: string;
  onText: (text: string) => void;
  onChanged: () => void;
}) {
  const fieldId = useId();
  const [busy, setBusy] = useState(false);
  const fee = eventFee(event);
  const base = useMemo(() => rowsFromPresence(present), [present]);
  const total = parseAmount(text, "silver") ?? 0n;
  const distributable = feeBreakdown(total, fee).distributable;
  const presence = usePresenceDraft(event.id, base, distributable);
  const rows = presence.rows;
  const totals = settlementTotals(total, fee, rows);
  const sum = presenceSum(rows);
  /*
   * AC#8: taxa maior que o total não chega na API. A frase inteira (a mesma do 409) fica no passo 2,
   * que é onde se conserta; aqui basta dizer por que o botão não vai, sem repetir o parágrafo colado.
   */
  const blocked = total > 0n && totals.exceedsTotal;

  async function create() {
    setBusy(true);
    try {
      // A presença vai antes: é ela que pesa a divisão, e o rascunho nasce já com a lista ajustada.
      await presence.save();
      await splitsApi.createSplit(event.id, total);
      toast.success("Divisão calculada", { description: "Confira a presença e o que cada um recebe antes de confirmar." });
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível calcular a divisão."));
    } finally {
      setBusy(false);
    }
  }

  async function savePresence() {
    setBusy(true);
    try {
      await presence.save();
      presence.reset();
      toast.success("Presença salva", { description: "Ela vale para as próximas levas e para o prêmio de presença em Buffunfa." });
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível salvar a presença."));
    } finally {
      setBusy(false);
    }
  }

  // Arquivado e já dividido: a leva confirmada acima é o registro. Uma prévia de 0% aqui não é oferta nenhuma.
  if (!open && hasConfirmed) return null;

  if (present.length === 0)
    return (
      <div className="rounded-xl border border-dashed px-4 py-8 text-center">
        <Users className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden />
        <p className="font-medium">Ninguém foi medido na call deste evento.</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          A presença é contada no canal do evento, entre o início e o fim. Sem ninguém lá, não há o que dividir — resta acertar a taxa e arquivar.
        </p>
      </div>
    );

  return (
    <div className="space-y-4">
      {open && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-muted/40 p-3">
          <div>
            <Label htmlFor={fieldId}>{hasConfirmed ? "Total desta nova leva" : "Total arrecadado na leva"}</Label>
            <Input
              id={fieldId}
              inputMode="numeric"
              value={text}
              onChange={(e) => onText(e.target.value)}
              placeholder="10.000.000"
              className="num mt-1.5 w-48 text-lg"
            />
          </div>
          <Button disabled={busy || total <= 0n || blocked || !sum.ok} onClick={() => void create()}>
            <Calculator />
            Calcular divisão
          </Button>
          {presence.dirty && (
            <Button variant="outline" disabled={busy} onClick={() => void savePresence()}>
              <Save />
              Salvar só a presença
            </Button>
          )}
        </div>
      )}

      {open && <PresenceFooter sum={sum} />}

      {blocked && (
        <p role="alert" className="flex items-start gap-2 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <span>A taxa do evento não cabe neste total. Baixe a taxa no passo 2 ou aumente o total.</span>
        </p>
      )}

      {!open && (
        <p className="text-sm text-muted-foreground">Este evento foi arquivado sem nenhuma divisão de loot. Ficou registrado quem esteve na call:</p>
      )}
      <SettlementTable
        rows={rows}
        onPresenceChange={open ? presence.setPresence : undefined}
        caption={open ? "Quem esteve na call — a presença de cada um é o peso da divisão" : "Quem esteve na call"}
      />
    </div>
  );
}

/* ------------------------------------------------------------ rascunho */

function DraftEditor({
  event,
  split,
  present,
  open,
  onChanged,
}: {
  event: EventDto;
  split: LootSplitDto;
  present: SplitPresenceDto[];
  open: boolean;
  onChanged: () => void;
}) {
  const totalId = useId();
  // A taxa do rascunho é a que ele congelou no momento em que nasceu, não a que está no evento agora.
  const fee = feeFromDto(split.fee);
  const [totalText, setTotalText] = useState(() => formatAmount(BigInt(split.totalSilver), "silver"));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { ability } = useCurrentUser();

  const total = parseAmount(totalText, "silver") ?? 0n;
  const distributable = feeBreakdown(total, fee).distributable;
  // A medição crua vem da presença do evento: é o que deixa a tela dizer "medido 72%, você pôs 100%".
  const measured = useMemo(() => new Map(present.map((p) => [p.discordUserId, p.measuredPresenceBp])), [present]);
  const base = useMemo(() => rowsFromSplit(split, measured), [split, measured]);
  const presence = usePresenceDraft(event.id, base, distributable);
  const rows = presence.rows;
  const totals = settlementTotals(total, fee, rows);
  const sum = presenceSum(rows);
  const blocked = confirmBlockedReason(total, fee, rows);
  const totalDirty = total !== BigInt(split.totalSilver);
  const dirty = totalDirty || presence.dirty;

  /**
   * Presença primeiro, total depois. A ordem importa: gravar a presença recalcula o rascunho inteiro
   * no servidor, e o total chega em cima de uma divisão que já é a de agora.
   */
  async function persist(): Promise<void> {
    await presence.save();
    if (totalDirty) await splitsApi.updateSplit(event.id, split.id, total);
    presence.reset();
  }

  async function save() {
    setBusy(true);
    try {
      await persist();
      toast.success("Rascunho salvo");
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível salvar o rascunho."));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(paidInGameLineIds: string[]) {
    setBusy(true);
    try {
      // Salva antes de confirmar: o que o caller está vendo na tela é o que tem que ser creditado.
      if (dirty) await persist();
      await splitsApi.confirmSplit(event.id, split.id, paidInGameLineIds);
      const paid = paidInGameLineIds.length;
      toast.success("Split confirmado", {
        description:
          paid > 0
            ? `${paid === 1 ? "1 pessoa ficou" : `${paid} pessoas ficaram`} registrada${paid === 1 ? "" : "s"} como paga${paid === 1 ? "" : "s"} no jogo. O resto caiu na carteira. Marcou errado? A staff desfaz na leva.`
            : "A prata caiu na carteira de quem participou. Correção, agora, só por estorno.",
      });
      setConfirming(false);
      onChanged();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível confirmar o split."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Label htmlFor={totalId}>Total arrecadado na leva</Label>
          <Input
            id={totalId}
            inputMode="numeric"
            disabled={!open}
            value={totalText}
            onChange={(e) => setTotalText(e.target.value)}
            className="num mt-1.5 w-48 text-lg"
          />
        </div>
        <Pill tone={open ? "warning" : "neutral"} icon={<Pencil aria-hidden />}>
          rascunho{dirty ? " · alterado" : ""}
        </Pill>
      </div>

      <SettlementTable
        rows={rows}
        totals={totals}
        ownerNick={event.ownerNick}
        fee={fee}
        onPresenceChange={open ? presence.setPresence : undefined}
        caption="Presença de cada um nesta leva, e a prata que sai dela"
      />

      {/* Rodapé do dinheiro: o divisor da conta é o número-chave, e o botão de confirmar fica do lado dele. */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border bg-muted/40 px-4 py-3">
        <PresenceFooter sum={sum} />
        {open && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy || !dirty} onClick={() => void save()}>
              <Save />
              Salvar rascunho
            </Button>
            <Button disabled={busy || blocked !== null} onClick={() => setConfirming(true)} title={blocked ?? undefined}>
              <Check />
              Confirmar e creditar
            </Button>
          </div>
        )}
      </div>

      {open && blocked && (
        <p role="alert" className="flex items-start gap-2 text-sm text-muted-foreground">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span>{blocked}</span>
        </p>
      )}

      {confirming && (
        <ConfirmSplitDialog
          rows={rows}
          totals={totals}
          fee={fee}
          ownerNick={event.ownerNick}
          busy={busy}
          canPayInGame={canMarkPaidInGame(ability, event.ownerUserId)}
          ownerLineId={split.lines.find((l) => l.userId === event.ownerUserId)?.id ?? null}
          onClose={() => setConfirming(false)}
          onConfirm={(ids) => void confirm(ids)}
        />
      )}
    </div>
  );
}

/**
 * O divisor da conta, dito em voz alta (PE2).
 *
 * Substitui o "100% — a divisão fecha" de antes, que não existe mais: a presença **não** soma 100%, e
 * mostrar o total somado é o que explica por que quem ficou 100% na call levou 40% da prata. Quando
 * ninguém tem presença, este é o lugar onde o caller descobre por que o botão não vai (AC#7).
 */
function PresenceFooter({ sum }: { sum: ReturnType<typeof presenceSum> }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className={cn("num text-3xl font-semibold", sum.ok ? "text-foreground" : "text-destructive")}>{formatShare(sum.sumBp)}</span>
      <span className="max-w-64 text-sm text-muted-foreground">{presenceSumText(sum)}</span>
    </p>
  );
}

/* ------------------------------------------------------------ confirmado */

function ConfirmedSplit({
  eventId,
  split,
  index,
  ownerNick,
  open,
  onChanged,
}: {
  eventId: string;
  split: LootSplitDto;
  index: number;
  ownerNick: string | null;
  /** Evento não arquivado: só aí a staff pode estornar (Q26). */
  open: boolean;
  onChanged: () => void;
}) {
  const { ability } = useCurrentUser();
  const [reversing, setReversing] = useState(false);
  const canReverse = ability.can("manage", "LootSplit");
  const reversal = split.reversal;
  const fee = feeFromDto(split.fee);
  const rows = rowsFromSplit(split);
  const totals = {
    total: BigInt(split.totalSilver),
    feeSilver: BigInt(split.feeSilver),
    distributable: BigInt(split.distributableSilver),
    residual: BigInt(split.residualSilver),
    paid: rows.reduce((sum, r) => sum + r.amount, 0n),
    ownerSilver: BigInt(split.feeSilver) + BigInt(split.residualSilver),
    exceedsTotal: false,
  };

  return (
    <div className="rounded-xl border">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/40 px-3 py-2.5">
        {reversal ? (
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <RotateCcw className="size-4 text-muted-foreground" aria-hidden />
            Leva <span className="num">{index}</span>
            <Pill tone="destructive" icon={<RotateCcw aria-hidden />}>
              Estornada
            </Pill>
          </p>
        ) : (
          <p className="flex items-center gap-2 font-medium">
            <Lock className="size-4 text-success" aria-hidden />
            Leva <span className="num">{index}</span> confirmada
            <span className="num text-sm font-normal text-muted-foreground">{split.confirmedAt ? formatDateTime(split.confirmedAt) : ""}</span>
          </p>
        )}
        {reversal ? (
          <span className="text-lg font-semibold text-muted-foreground line-through">
            <Amount currency="silver" value={totals.total} />
          </span>
        ) : (
          <Amount currency="silver" value={totals.total} className="text-lg font-semibold" />
        )}
      </div>
      <div className="space-y-3 p-2 sm:p-3">
        {reversal && (
          <p className="flex items-start gap-2 rounded-lg border bg-muted px-3 py-2 text-sm">
            <RotateCcw className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 break-words">
              Estornada em <span className="num">{formatDateTime(reversal.at)}</span> por {reversal.byNick ?? "sem autor registrado"}: {reversal.reason}
            </span>
          </p>
        )}
        <SplitPayments eventId={eventId} split={split} index={index} onChanged={onChanged} />
        {/* A conta (presença, taxa, sobra) é conferência: fica a um clique, para quem recebeu vir primeiro. */}
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-1 max-sm:min-h-11 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 group-open:rotate-90" aria-hidden />
            Ver a conta da divisão
          </summary>
          <div className="mt-2">
            <SettlementTable rows={rows} totals={totals} fee={fee} ownerNick={ownerNick} caption={`Leva ${index}: o que cada um recebeu`} />
          </div>
        </details>
        {!reversal && <ReversalNote open={open} canReverse={canReverse} hasPaid={recipientsOf(split).some(isPaidInGame)} onReverse={() => setReversing(true)} />}
      </div>
      {reversing && (
        <ReverseSplitDialog
          eventId={eventId}
          splitId={split.id}
          index={index}
          onClose={() => setReversing(false)}
          onDone={() => {
            setReversing(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/**
 * O que a leva confirmada diz a cada papel sobre estorno (TASK-098). Staff vê o botão; quem não é staff lê
 * que precisa pedir; evento arquivado não estorna, para nenhum dos dois.
 */
function ReversalNote({ open, canReverse, hasPaid, onReverse }: { open: boolean; canReverse: boolean; hasPaid: boolean; onReverse: () => void }) {
  if (!open)
    return (
      <p className="flex items-start gap-2 rounded-lg border bg-muted px-3 py-2 text-sm">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span>Evento arquivado: a leva não pode mais ser estornada. O registro fica como está.</span>
      </p>
    );
  if (!canReverse)
    return (
      <p className="flex items-start gap-2 rounded-lg border bg-muted px-3 py-2 text-sm">
        <RotateCcw className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span>Só a staff estorna uma leva. Se alguém recebeu por engano, peça para a staff.</span>
      </p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">
        Estornar cancela a leva para todas as pessoas.
        {hasPaid && " Se só alguém não recebeu no jogo, use Desfazer pago no jogo."}
      </span>
      <Button variant="outline" size="sm" className="text-destructive max-sm:min-h-11" onClick={onReverse}>
        <RotateCcw />
        Estornar leva inteira
      </Button>
    </div>
  );
}

/* --------------------------------------------------------------- tabela */

/**
 * A tabela do dinheiro. Ela fecha de cima a baixo de propósito: as pessoas, depois a taxa e a sobra
 * (que têm dono e nome), depois o total. Quem confere a conta precisa ver a prata toda em um lugar só.
 */
function SettlementTable({
  rows,
  totals,
  fee,
  ownerNick,
  onPresenceChange,
  caption,
}: {
  rows: SettlementRow[];
  totals?: ReturnType<typeof settlementTotals>;
  fee?: EventFee;
  ownerNick?: string | null;
  /** Ausente = tabela só de leitura (leva confirmada, evento arquivado). */
  onPresenceChange?: (key: string, presenceBp: number) => void;
  caption: string;
}) {
  const owner = ownerNick ?? "o caller do evento";
  // Um id-base por tabela; os de cada linha saem da chave (snowflake, única na tabela). Nada repete na página.
  const baseId = useId();
  const seloId = (key: string) => `${baseId}-selo-${key}`;
  const dicaId = (key: string) => `${baseId}-dica-${key}`;
  return (
    <div className="overflow-hidden rounded-xl border">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="w-full">Participante</TableHead>
            {/* Em 400px de largura não cabem quatro colunas sem empurrar a prata para fora da tela,
                e a prata é o número que se confere. O tempo vira uma linha abaixo do nome. */}
            <TableHead className="hidden text-right sm:table-cell">Tempo na call</TableHead>
            {/* Os dois números da PE2, lado a lado: o de cima se edita, o da direita sai dele. */}
            <TableHead className="text-right">Presença</TableHead>
            <TableHead className="text-right">Prata</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="w-full whitespace-normal">
                <span className="font-medium">{row.nick}</span>
                {row.roleName && <span className="ml-2 text-xs text-muted-foreground">{row.roleName}</span>}
                <span className="ml-2 inline-flex flex-wrap gap-1.5 align-middle">
                  {!row.signedUp && <Pill tone="warning">apareceu sem inscrição</Pill>}
                  {/* Não é erro: quem ficou na espera não tem vaga, então 0% é a regra, e o caller sobe na mão. */}
                  {row.waitlisted === true && (
                    <span id={seloId(row.key)} className="inline-flex">
                      <Pill tone="neutral">ficou na espera</Pill>
                    </span>
                  )}
                  {!row.hasAccount && <Pill tone="neutral">sem conta no painel</Pill>}
                </span>
                {/* Quem está na espera e ainda em 0%: diz por que o número é zero, sem parecer erro. Some ao subir. */}
                {row.waitlisted === true && row.presenceBp === 0 && (
                  <span id={dicaId(row.key)} className="block text-xs text-muted-foreground">
                    Não foi aceito no evento, então conta 0%. Para incluir, digite a presença.
                  </span>
                )}
                <span className="num block text-xs text-muted-foreground">
                  <span className="block sm:hidden">{row.presenceMs > 0 ? `${formatPresence(row.presenceMs)} na call` : "não entrou na call"}</span>
                  {/* A medição só é dita quando **discorda** do número digitado: repetir "medido 100%"
                      embaixo de um 100% seria ruído em toda linha. Fica aqui, e não na coluna da
                      presença, porque em 400px aquela coluna já divide o espaço com a prata. */}
                  {row.measuredPresenceBp !== null && row.measuredPresenceBp !== row.presenceBp && (
                    <span className="inline-flex items-center gap-1">
                      <Timer className="size-3" aria-hidden />
                      medido {formatShare(row.measuredPresenceBp)}
                    </span>
                  )}
                </span>
              </TableCell>
              <TableCell className="num hidden text-right text-muted-foreground sm:table-cell">{formatPresence(row.presenceMs)}</TableCell>
              <TableCell className="px-1 text-right align-top sm:px-3">
                {onPresenceChange ? (
                  <PresenceInput
                    nick={row.nick}
                    row={row}
                    describedBy={
                      row.waitlisted === true ? (row.presenceBp === 0 ? `${seloId(row.key)} ${dicaId(row.key)}` : seloId(row.key)) : undefined
                    }
                    onChange={(bp) => onPresenceChange(row.key, bp)}
                  />
                ) : (
                  <span className="num font-medium">{formatShare(row.presenceBp)}</span>
                )}
              </TableCell>
              <TableCell className="px-2 text-right align-top sm:px-3">
                <Amount currency="silver" value={row.amount} className={cn("font-semibold", row.amount === 0n && "text-muted-foreground")} />
                {/* O terceiro número não ganha coluna: ele **explica** a prata, e a coluna extra
                    empurraria o valor para fora da tela em 400px. */}
                {/* "da divisão" só entra onde cabe: em 400px essas três palavras empurravam a prata
                    para fora do card, e é a prata que se confere. */}
                <span className="num block text-xs text-muted-foreground">
                  {row.shareBp > 0 ? formatShare(row.shareBp) : "não recebe"}
                  {row.shareBp > 0 && <span className="hidden sm:inline"> da divisão</span>}
                </span>
              </TableCell>
            </TableRow>
          ))}

          {totals && fee && (
            <>
              <TableRow className="border-t-2">
                <TableCell className="whitespace-normal">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Crown className="size-3.5 text-muted-foreground" aria-hidden />
                    Taxa do evento
                  </span>
                  <span className="text-xs text-muted-foreground">{formatEventFee(fee)} retidos antes da divisão, para {owner}</span>
                </TableCell>
                <TableCell className="hidden sm:table-cell" />
                <TableCell />
                <TableCell className="text-right">
                  <Amount currency="silver" value={totals.feeSilver} className="font-semibold" />
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="whitespace-normal">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Crown className="size-3.5 text-muted-foreground" aria-hidden />
                    Sobra do arredondamento
                  </span>
                  <span className="text-xs text-muted-foreground">sobra que não coube na divisão, também para {owner}</span>
                </TableCell>
                <TableCell className="hidden sm:table-cell" />
                <TableCell />
                <TableCell className="text-right">
                  <Amount currency="silver" value={totals.residual} className="font-semibold" />
                </TableCell>
              </TableRow>
              <TableRow className="bg-muted/60 hover:bg-muted/60">
                <TableCell className="font-semibold">Total da leva</TableCell>
                <TableCell className="hidden sm:table-cell" />
                <TableCell />
                <TableCell className="text-right">
                  <Amount currency="silver" value={totals.total} className="text-lg font-semibold" />
                </TableCell>
              </TableRow>
            </>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * A presença editável (PE1): 0 a 100%, independente de todo mundo.
 *
 * Embaixo do campo fica a medição da call quando ela **discorda** do que está digitado — dito só
 * quando é notícia, porque repetir "medido 100%" embaixo de um 100% seria ruído em toda linha. É o
 * que dá ao caller o direito de discordar do relógio sem ficar às cegas.
 */
function PresenceInput({
  nick,
  row,
  describedBy,
  onChange,
}: {
  nick: string;
  row: SettlementRow;
  /** Ids do selo (e da dica, quando existe) que descrevem o campo. Ausente = nada a descrever. */
  describedBy?: string;
  onChange: (presenceBp: number) => void;
}) {
  const [text, setText] = useState(() => (row.presenceBp / 100).toString().replace(".", ","));
  const parsed = parsePercentBp(text || "0");

  return (
    <span className="inline-flex items-center gap-1">
      <Input
        aria-label={`Presença de ${nick} em porcentagem`}
        aria-describedby={describedBy}
        inputMode="decimal"
        value={text}
        aria-invalid={parsed === null}
        onChange={(e) => {
          setText(e.target.value);
          const bp = parsePercentBp(e.target.value || "0");
          if (bp !== null) onChange(bp);
        }}
        className="num h-8 w-14 px-2 text-right sm:w-20 sm:px-3"
      />
      <span className="text-sm text-muted-foreground">%</span>
    </span>
  );
}

/* ------------------------------------------------------------- diálogo */

/**
 * Última tela antes da prata virar lançamento (AC#7). Mostra o antes-e-depois inteiro, porque é aqui
 * que o caller confere se o que ele digitou virou o que ele queria — e diz, sem rodeio, que não volta.
 */
function ConfirmSplitDialog({
  rows,
  totals,
  fee,
  ownerNick,
  ownerLineId,
  busy,
  canPayInGame,
  onClose,
  onConfirm,
}: {
  rows: SettlementRow[];
  totals: ReturnType<typeof settlementTotals>;
  fee: EventFee;
  ownerNick: string | null;
  /** Linha do próprio caller, quando ele participou: é a mesma pessoa que leva a taxa e a sobra. */
  ownerLineId: string | null;
  busy: boolean;
  /** Sem a permissão (PF10) não há marcação nenhuma: tudo, inclusive taxa e sobra, vai para a carteira. */
  canPayInGame: boolean;
  onClose: () => void;
  onConfirm: (paidInGameLineIds: string[]) => void;
}) {
  const paid = rows.filter((r) => r.amount > 0n);
  // SP2: todo mundo começa marcado como pago no jogo — o caller costuma dividir na hora. Desmarca quem não recebeu.
  const payable = canPayInGame ? paid.filter((r) => r.hasAccount && r.lineId) : [];
  const [marked, setMarked] = useState<Set<string>>(() => new Set(payable.map((r) => r.lineId!)));
  const toggle = (lineId: string) =>
    setMarked((m) => {
      const next = new Set(m);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return next;
    });
  const markedRows = payable.filter((r) => marked.has(r.lineId!));
  // Sem a permissão a taxa e a sobra não entram pagas: vão para a carteira com o resto.
  const ownerInGame = canPayInGame ? totals.ownerSilver : 0n;
  const inGame = markedRows.reduce((sum, r) => sum + r.amount, 0n) + ownerInGame;
  const toWallet = totals.paid + totals.ownerSilver - inGame;
  // A taxa e a sobra entram pagas sempre (SP3): o caller conta como pessoa mesmo com tudo desmarcado.
  const inGamePeople = markedRows.length + (ownerInGame > 0n && !markedRows.some((r) => r.lineId === ownerLineId) ? 1 : 0);
  const noneMarked = markedRows.length === 0;
  const Row = canPayInGame ? "label" : "div";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onOpenAutoFocus={(e) => {
          // Foco no conteúdo, sem rolar: um botão do rodapé levava o diálogo até o fim no celular e o título sumia.
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>Confirmar a divisão?</DialogTitle>
          <DialogDescription>
            A prata vira lançamento no extrato de cada um agora. Lançamento não se apaga nem se edita: se algo estiver errado, a correção depois é um estorno feito pela
            staff.
          </DialogDescription>
        </DialogHeader>

        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 rounded-xl border p-3 text-sm">
          <dt>Total bruto da leva</dt>
          <dd>
            <Amount currency="silver" value={totals.total} className="font-semibold" />
          </dd>
          <dt className="text-muted-foreground">Taxa do evento ({formatEventFee(fee)})</dt>
          <dd className="text-muted-foreground">
            <Amount currency="silver" value={-totals.feeSilver} />
          </dd>
          <dt className="text-muted-foreground">Sobra do arredondamento</dt>
          <dd className="text-muted-foreground">
            <Amount currency="silver" value={-totals.residual} />
          </dd>
          <dt className="border-t pt-2">Dividido entre {paid.length === 1 ? "1 pessoa" : `${paid.length} pessoas`}, pela presença</dt>
          <dd className="border-t pt-2">
            <Amount currency="silver" value={totals.paid} className="font-semibold" />
          </dd>
        </dl>

        <fieldset className="min-w-0 space-y-2">
          {canPayInGame ? (
            <>
              <legend className="float-left text-sm font-medium">Quem já recebeu no jogo?</legend>
              {payable.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="float-right max-sm:min-h-11"
                  disabled={busy}
                  onClick={() => setMarked(new Set(noneMarked ? payable.map((r) => r.lineId!) : []))}
                >
                  {noneMarked ? "Marcar todas" : "Desmarcar todas"}
                </Button>
              )}
              <p className="clear-both text-xs text-muted-foreground">
                Marcado: a prata entra e sai do extrato como já sacada, sem passar pela fila. Desmarque quem não recebeu — fica na carteira para pedir saque. Só dá para marcar
                agora; se marcar errado, a staff desfaz.
              </p>
            </>
          ) : (
            <div className="space-y-1 text-sm">
              <p>Tudo vai para a carteira de cada um, taxa e sobra inclusive.</p>
              <p className="text-muted-foreground">Para registrar quem já recebeu no jogo, peça a alguém com essa permissão.</p>
            </div>
          )}
          <ul className="max-h-56 divide-y overflow-y-auto rounded-xl border text-sm">
            {paid.map((row) => {
              const canMark = row.hasAccount && !!row.lineId;
              const checked = canMark && marked.has(row.lineId!);
              return (
                <li key={row.key}>
                  <Row
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 transition-colors duration-150",
                      !canMark ? "text-muted-foreground" : canPayInGame && "cursor-pointer hover:bg-muted/60 has-focus-visible:bg-muted/60",
                    )}
                  >
                    {canPayInGame && (
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        disabled={!canMark || busy}
                        checked={checked}
                        onChange={() => toggle(row.lineId!)}
                        aria-label={`${row.nick} já recebeu no jogo`}
                      />
                    )}
                    <span className="min-w-0 flex-1 break-words">
                      {row.nick} <span className="num text-muted-foreground">{formatShare(row.shareBp)} da divisão</span>
                      <span className="block text-xs text-muted-foreground">
                        {!canMark ? "sem conta no painel: não recebe pelo painel" : checked ? "pago no jogo" : "vai para a carteira"}
                      </span>
                    </span>
                    <Amount currency="silver" value={row.amount} className="font-semibold" />
                  </Row>
                </li>
              );
            })}
            {totals.ownerSilver > 0n && (
              <li className="flex items-center gap-3 bg-muted/40 px-3 py-2.5">
                <Crown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 break-words">
                  {ownerNick ?? "Caller do evento"}
                  <span className="block text-xs text-muted-foreground">taxa e sobra: {canPayInGame ? "paga no jogo, automaticamente" : "vai para a carteira"}</span>
                </span>
                <Amount currency="silver" value={totals.ownerSilver} className="font-semibold" />
              </li>
            )}
            {paid.length === 0 && <li className="px-3 py-2 text-muted-foreground">Ninguém recebe prata nesta leva.</li>}
          </ul>
          {canPayInGame ? (
            <div aria-live="polite" className={cn("rounded-lg border px-3 py-2 text-sm", inGame > 0n ? "border-warning/40 bg-warning/10" : "bg-muted/40")}>
              {inGame > 0n ? (
                <p className="font-medium">
                  <span className="num">{peopleText(inGamePeople)}</span> e <Amount currency="silver" value={inGame} className="font-semibold" /> de prata vão ser registradas como
                  já pagas.
                </p>
              ) : (
                <p className="font-medium">Ninguém vai ser registrado como pago.</p>
              )}
              <p className="num text-xs text-muted-foreground">
                Para a carteira: <Amount currency="silver" value={toWallet} className="font-medium text-foreground" />
                {totals.ownerSilver > 0n && " · a taxa e a sobra do caller entram sempre como pagas"}
              </p>
            </div>
          ) : (
            <p className="num text-right text-xs text-muted-foreground">
              Para a carteira: <Amount currency="silver" value={toWallet} className="font-medium text-foreground" />
            </p>
          )}
        </fieldset>

        <DialogFooter>
          {/* Sem botão focado ao abrir: Enter logo ao abrir não pode lançar prata, porque lançamento não volta. */}
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button disabled={busy} aria-busy={busy} onClick={() => onConfirm(payable.filter((r) => marked.has(r.lineId!)).map((r) => r.lineId!))}>
            {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Coins />}
            {busy ? "Confirmando…" : "Confirmar e creditar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Aviso de arquivamento bloqueado por rascunho (AC#10): dito antes do clique, não num 409 depois. */
export function DraftBlocksArchiveNote({ className }: { className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm", className)}>
      <Archive className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <span>Há um loot split em rascunho. Confirme a divisão antes de arquivar — depois de arquivado, essa prata não tem mais como ser distribuída.</span>
    </p>
  );
}
