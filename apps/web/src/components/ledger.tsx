import type { ReactNode } from "react";
import { ArrowDownLeft, ArrowUpRight, RotateCcw, Scissors, ShoppingBag, SlidersHorizontal, Ticket, Trophy, UserPlus, Wrench } from "lucide-react";
import { CURRENCY_LABELS, describeLedgerAuthor, isMaintenanceLedgerEntry, LEDGER_ENTRY_KIND_LABELS, LEDGER_CURRENCY_FILTERS, type Currency, type LedgerCurrencyFilter, type LedgerEntryKind, type MemberLedgerEntryDto } from "@albion-hub/shared";
import { Pill, Amount, type Tone } from "@/components/display";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Link } from "react-router";

/** Origem do lançamento: ícone + rótulo PT-BR + tom, nunca só cor. */
const LEDGER_KIND_META: Record<LedgerEntryKind, { icon: ReactNode; tone: Tone }> = {
  split_payout: { icon: <ArrowDownLeft />, tone: "neutral" },
  split_fee: { icon: <Scissors />, tone: "neutral" },
  withdrawal: { icon: <ArrowUpRight />, tone: "info" },
  reversal: { icon: <RotateCcw />, tone: "destructive" },
  adjustment: { icon: <SlidersHorizontal />, tone: "warning" },
  // Compra na loja (TASK-059): o lançamento só aparece na entrega (TASK-060) — antes disso a compra é reserva.
  purchase: { icon: <ShoppingBag />, tone: "neutral" },
  // Taxa de entrada (TASK-058): tom da Buffunfa, porque é sempre nela que ela é cobrada (F6-12).
  entry_fee: { icon: <Ticket />, tone: "brand" },
  // Presença em evento (TASK-057): a primeira fonte de Buffunfa, e a única que cria moeda do nada.
  event_attendance: { icon: <Trophy />, tone: "neutral" },
  // Indicação (TASK-074): dois lançamentos por indicação, um de cada lado, sempre em Buffunfa.
  referral: { icon: <UserPlus />, tone: "brand" },
};

/** O mínimo que a tabela precisa saber de um lançamento. Valor é bigint: nunca `number` (Q20). */
export interface LedgerRow extends Omit<MemberLedgerEntryDto, "amount" | "author"> {
  amount: bigint;
  author?: MemberLedgerEntryDto["author"];
  /** Só o extrato geral traz a pessoa, o evento e o estorno que desfez a linha. */
  person?: { id: string; name: string };
  event?: { id: string; name: string; code: string } | null;
  reversedBy?: string | null;
}

/**
 * Modo do extrato geral (TASK-099). Sem esta prop a tabela é a de sempre (carteira e extrato do membro).
 * Com ela, ganha a coluna Pessoa, a coluna Evento (link para a Central, já naquele evento), e as linhas de
 * estorno ganham os links "ver original" / "ver estorno". Quem decide onde o alvo está (na lista ou num detalhe) é a página.
 */
export interface GuildLedgerTableOptions {
  /** Lançamento destacado (rolado até ele e marcado). */
  highlightId?: string | null;
  onOpenEntry: (id: string) => void;
}

/**
 * Tabela do extrato (TASK-031/TASK-051). Uma só, porque a carteira do membro e o extrato que a staff
 * abre para responder "cadê minha prata" precisam dizer a mesma coisa da mesma forma — duas tabelas
 * divergiriam na primeira mudança e a conversa entre staff e membro passaria a ter duas versões.
 *
 * `showAuthor` é a única diferença: quem lê o próprio extrato não pergunta quem lançou.
 */
export function LedgerTable({ entries, showAuthor = false, guild }: { entries: LedgerRow[]; showAuthor?: boolean; guild?: GuildLedgerTableOptions }) {
  // Estorno lançado na mesma página: risca o original em vez de deixar duas linhas que parecem contradição.
  const reversed = new Set(entries.map((e) => e.reversalOf).filter((id): id is string => !!id));
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="hidden sm:table-cell">Data</TableHead>
          {guild && <TableHead className="hidden sm:table-cell">Pessoa</TableHead>}
          <TableHead>Lançamento</TableHead>
          {guild && <TableHead className="hidden md:table-cell">Evento</TableHead>}
          <TableHead className="hidden sm:table-cell">Moeda</TableHead>
          <TableHead className="hidden md:table-cell">Origem</TableHead>
          {showAuthor && <TableHead className="hidden lg:table-cell">Autor</TableHead>}
          {/* No celular do extrato da guilda o valor sobe para a primeira linha da célula Lançamento. */}
          <TableHead className={cn("text-right", guild && "hidden sm:table-cell")}>Valor</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((e) => {
          const isReversed = reversed.has(e.id) || !!e.reversedBy;
          if (guild) return <GuildLedgerRow key={e.id} entry={e} isReversed={isReversed} highlighted={guild.highlightId === e.id} showAuthor={showAuthor} onOpenEntry={guild.onOpenEntry} />;
          const meta = LEDGER_KIND_META[e.kind];
          const label = LEDGER_ENTRY_KIND_LABELS[e.kind];
          const maintenance = isMaintenanceLedgerEntry(e);
          // Só faz sentido com `author` presente; a carteira do membro não passa a coluna e nem o texto.
          const author = showAuthor ? describeLedgerAuthor({ ...e, amount: "0", author: e.author ?? null }) : null;
          return (
            <TableRow key={e.id}>
              <TableCell className="num hidden text-sm text-muted-foreground sm:table-cell">{formatDateTime(e.createdAt)}</TableCell>
              <TableCell className="w-full max-w-0 whitespace-normal">
                {/* O motivo é justamente o que alguém vai questionar: deixa quebrar em duas linhas em vez de cortar. */}
                <p className={cn("line-clamp-2 font-medium break-words", isReversed && "text-muted-foreground line-through")}>{e.memo ?? label}</p>
                <p className={cn("text-xs break-words", e.kind === "reversal" ? "text-destructive" : "text-muted-foreground")}>
                  <span className="sm:hidden">{formatDateTime(e.createdAt)} · </span>
                  {e.memo ? label : "Sem descrição"}
                  {/* No celular as colunas Moeda e Autor não existem: descem pra cá em vez de sumir. */}
                  <span className="sm:hidden"> · {CURRENCY_LABELS[e.currency]}</span>
                  {author && <span className="lg:hidden"> · {author}</span>}
                  {isReversed && " · estornado depois"}
                </p>
              </TableCell>
              {/* A moeda é coluna própria, não só a cor do número: cor sozinha não é rótulo (F6-27). */}
              <TableCell className="hidden sm:table-cell">
                <CurrencyTag currency={e.currency} />
              </TableCell>
              <TableCell className="hidden md:table-cell">
                <Pill tone={maintenance ? "warning" : meta.tone} icon={maintenance ? <Wrench /> : meta.icon}>
                  {maintenance ? "Ajuste da manutenção" : label}
                </Pill>
              </TableCell>
              {showAuthor && (
                <TableCell className="hidden max-w-[9rem] truncate text-sm lg:table-cell">
                  <span className={cn(e.author ? "text-foreground" : "text-muted-foreground")}>{author}</span>
                </TableCell>
              )}
              <TableCell className="text-right">
                <Amount value={e.amount} currency={e.currency} signed className={cn("font-semibold", amountTone(e, isReversed))} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Cor do valor: estornado riscado; Buffunfa no ouro da marca; prata positiva em verde; negativa neutra. */
function amountTone(e: LedgerRow, isReversed: boolean): string {
  if (isReversed) return "text-muted-foreground line-through";
  if (e.currency === "buffunfa") return "text-brand";
  return e.amount > 0n ? "text-success" : "text-foreground";
}

/** Área de toque de 44px sem aumentar o texto: um pseudo-elemento invisível em volta do link ou botão. */
const TAP_AREA = "relative before:absolute before:-inset-x-2 before:-inset-y-3.5 before:content-['']";

/**
 * Linha do extrato da guilda. Desktop: Data, Pessoa (forte, logo depois do Valor), Lançamento, Evento, Moeda,
 * Origem, Valor. Celular: uma célula só, em quatro linhas: pessoa e valor; tipo e moeda; descrição; e, em tom
 * discreto, data, evento (link), autor e o vínculo de estorno. Só o tipo "Estorno" usa a cor de estorno.
 */
function GuildLedgerRow({ entry: e, isReversed, highlighted, showAuthor, onOpenEntry }: { entry: LedgerRow; isReversed: boolean; highlighted: boolean; showAuthor: boolean; onOpenEntry: (id: string) => void }) {
  const label = LEDGER_ENTRY_KIND_LABELS[e.kind];
  const maintenance = isMaintenanceLedgerEntry(e);
  const isReversal = e.kind === "reversal";
  const meta = LEDGER_KIND_META[e.kind];
  const author = describeLedgerAuthor({ ...e, amount: "0", author: e.author ?? null });
  const amount = <Amount value={e.amount} currency={e.currency} signed className={cn("font-semibold", amountTone(e, isReversed))} />;
  const eventLink = e.event && (
    <Link className={cn("underline-offset-4 hover:underline", TAP_AREA)} to={`/staff/eventos?evento=${e.event.id}`}>
      {e.event.name}
    </Link>
  );
  return (
    <TableRow id={`lancamento-${e.id}`} className={cn(highlighted && "bg-accent")} data-highlighted={highlighted || undefined}>
      <TableCell className="num hidden text-sm text-muted-foreground sm:table-cell">{formatDateTime(e.createdAt)}</TableCell>
      <TableCell className="hidden max-w-[12rem] font-semibold break-words whitespace-normal text-foreground sm:table-cell">{e.person?.name ?? "—"}</TableCell>
      <TableCell className="w-full max-w-0 whitespace-normal">
        <div className="flex items-baseline justify-between gap-3 sm:block">
          <span className="min-w-0 font-semibold break-words text-foreground sm:hidden">{e.person?.name ?? "—"}</span>
          <span className="shrink-0 sm:hidden">{amount}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground sm:hidden">
          <span className={cn("font-medium", isReversal ? "text-destructive" : "text-foreground")}>{maintenance ? "Ajuste da manutenção" : label}</span>
          {" · "}
          {CURRENCY_LABELS[e.currency]}
        </p>
        <p className={cn("mt-0.5 line-clamp-2 font-medium break-words", isReversed && "text-muted-foreground line-through")}>{e.memo ?? label}</p>
        <p className="mt-1 text-xs break-words text-muted-foreground">
          <span className="num sm:hidden">{formatDateTime(e.createdAt)}</span>
          {e.event && (
            <span className="md:hidden">
              {" · "}
              {eventLink}
            </span>
          )}
          <span className="lg:hidden"> · {author}</span>
          {e.reversalOf && (
            <>
              {" · Estorno · "}
              <button type="button" className={cn("press underline-offset-4 hover:underline", TAP_AREA)} onClick={() => onOpenEntry(e.reversalOf!)}>
                ver original
              </button>
            </>
          )}
          {isReversed && (
            <>
              {" · Estornado"}
              {e.reversedBy && (
                <>
                  {" · "}
                  <button type="button" className={cn("press underline-offset-4 hover:underline", TAP_AREA)} onClick={() => onOpenEntry(e.reversedBy!)}>
                    ver estorno
                  </button>
                </>
              )}
            </>
          )}
        </p>
      </TableCell>
      <TableCell className="hidden max-w-[12rem] text-sm break-words whitespace-normal md:table-cell">
        {e.event ? <Link className="font-medium underline-offset-4 hover:underline" to={`/staff/eventos?evento=${e.event.id}`}>{e.event.name}</Link> : <span className="text-muted-foreground">—</span>}
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <CurrencyTag currency={e.currency} />
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <Pill tone={maintenance ? "warning" : meta.tone} icon={maintenance ? <Wrench /> : meta.icon}>
          {maintenance ? "Ajuste da manutenção" : label}
        </Pill>
      </TableCell>
      {showAuthor && (
        <TableCell className="hidden max-w-[9rem] truncate text-sm lg:table-cell">
          <span className={cn(e.author ? "text-foreground" : "text-muted-foreground")}>{author}</span>
        </TableCell>
      )}
      <TableCell className="hidden text-right sm:table-cell">{amount}</TableCell>
    </TableRow>
  );
}

/** Rótulo da moeda da linha. Buffunfa leva o ouro do `--brand` (doc-009); prata fica neutra. */
function CurrencyTag({ currency }: { currency: Currency }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 w-fit shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        currency === "buffunfa" ? "border-brand/40 bg-brand/10 text-brand" : "border-border bg-muted text-muted-foreground",
      )}
    >
      {CURRENCY_LABELS[currency]}
    </span>
  );
}

const FILTER_LABELS: Record<LedgerCurrencyFilter, string> = { all: "Todas", silver: CURRENCY_LABELS.silver, buffunfa: CURRENCY_LABELS.buffunfa };

/**
 * Filtro de moeda do extrato (F6-27). É **um** extrato com recorte, não duas telas: o default é "Todas"
 * porque a ordem cronológica das duas juntas é o que conta a história — pagou 20 na inscrição, recebeu 15
 * no fim, e a prata do split no meio.
 *
 * Sem animação de propósito: é um controle de uso repetido, e movimento aqui só atrasaria a leitura.
 */
export function CurrencyFilterTabs({ value, onChange }: { value: LedgerCurrencyFilter; onChange: (next: LedgerCurrencyFilter) => void }) {
  return (
    <div role="group" aria-label="Filtrar extrato por moeda" className="flex items-center gap-1 rounded-full border bg-muted/50 p-0.5">
      {LEDGER_CURRENCY_FILTERS.map((filter) => {
        const active = filter === value;
        return (
          <button
            key={filter}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(filter)}
            className={cn(
              "press rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              active && filter === "buffunfa" && "text-brand",
            )}
          >
            {FILTER_LABELS[filter]}
          </button>
        );
      })}
    </div>
  );
}
