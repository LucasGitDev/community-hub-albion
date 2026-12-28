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
  /** "ver original" / "ver estorno": rola até o lançamento se ele está na lista, senão abre o detalhe. */
  onOpenEntry: (id: string) => void;
  /** "ver detalhes" e o texto cortado: sempre abre o diálogo, mesmo quando a linha está na lista. */
  onShowDetail: (id: string) => void;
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
        {guild ? (
          // Ordem do extrato da guilda: Data, Pessoa, Valor, Lançamento, Evento, Moeda, Origem, Autor.
          // No celular o cabeçalho diz só "Lançamento", e fica fora da vista (o leitor de tela ainda lê).
          <TableRow className="hover:bg-transparent">
            <TableHead className="hidden md:table-cell">Data</TableHead>
            <TableHead className="hidden sm:table-cell">Pessoa</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Valor</TableHead>
            <TableHead className="sr-only sm:not-sr-only">Lançamento</TableHead>
            <TableHead className="hidden md:table-cell">Evento</TableHead>
            <TableHead className="hidden sm:table-cell">Moeda</TableHead>
            <TableHead className="hidden md:table-cell">Origem</TableHead>
            <TableHead className="hidden md:table-cell">Autor</TableHead>
          </TableRow>
        ) : (
        <TableRow className="hover:bg-transparent">
          <TableHead className="hidden sm:table-cell">Data</TableHead>
          <TableHead>Lançamento</TableHead>
          <TableHead className="hidden sm:table-cell">Moeda</TableHead>
          <TableHead className="hidden md:table-cell">Origem</TableHead>
          {showAuthor && <TableHead className="hidden lg:table-cell">Autor</TableHead>}
          {/* No celular do extrato da guilda o valor sobe para a primeira linha da célula Lançamento. */}
          <TableHead className="text-right">Valor</TableHead>
        </TableRow>
        )}
      </TableHeader>
      <TableBody>
        {entries.map((e) => {
          const isReversed = reversed.has(e.id) || !!e.reversedBy;
          if (guild) return <GuildLedgerRow key={e.id} entry={e} isReversed={isReversed} highlighted={guild.highlightId === e.id} showAuthor={showAuthor} onOpenEntry={guild.onOpenEntry} onShowDetail={guild.onShowDetail} />;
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
// Horizontal: 4px de cada lado, para a área de toque de um link não engolir o link vizinho separado por " · ".
const TAP_AREA = "relative before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-['']";

/**
 * Link com cara de link sem depender da cor: sublinhado discreto (opacidade menor), cheio no hover e no foco.
 * Usa a cor do texto em volta, então vale no claro e no escuro.
 */
export const INLINE_LINK = "underline underline-offset-4 decoration-current/40 hover:decoration-current focus-visible:decoration-current";

/**
 * Linha de metadados do extrato da guilda. Os itens ficam em flex com quebra e espaço entre eles, sem "·"
 * entre um item e outro: um separador ficava no fim de uma linha quando o item seguinte quebrava. O "·" só
 * existe dentro de um item que não quebra (estorno e original). O `gap-y-3` deixa 12px entre as linhas
 * quebradas, para a área de toque de 44px de um link não cair em cima do link da linha de baixo.
 */
function MetaLine({ items, className }: { items: (ReactNode | false | null | undefined)[]; className: string }) {
  const present = items.filter((item): item is ReactNode => item !== false && item !== null && item !== undefined);
  return (
    <div data-meta className={cn("flex flex-wrap items-center gap-x-3 gap-y-3", className)}>
      {present.map((item, i) => (
        <span key={i}>{item}</span>
      ))}
    </div>
  );
}

/**
 * Linha do extrato da guilda. Desktop: Data, Pessoa, Valor (à direita, forte), Lançamento, Evento, Moeda,
 * Origem, Autor. Celular: uma célula em quatro linhas: pessoa e valor; tipo e moeda; descrição; e, em tom
 * discreto, data · evento · autor · estorno. Só o tipo Estorno usa a cor de estorno. "ver detalhes" abre o
 * diálogo com tudo, inclusive o que a linha corta.
 */
function GuildLedgerRow({
  entry: e,
  isReversed,
  highlighted,
  showAuthor,
  onOpenEntry,
  onShowDetail,
}: {
  entry: LedgerRow;
  isReversed: boolean;
  highlighted: boolean;
  showAuthor: boolean;
  onOpenEntry: (id: string) => void;
  onShowDetail: (id: string) => void;
}) {
  const label = LEDGER_ENTRY_KIND_LABELS[e.kind];
  const maintenance = isMaintenanceLedgerEntry(e);
  const isReversal = e.kind === "reversal";
  const meta = LEDGER_KIND_META[e.kind];
  const author = describeLedgerAuthor({ ...e, amount: "0", author: e.author ?? null });
  const amount = <Amount value={e.amount} currency={e.currency} signed className={cn("font-semibold", amountTone(e, isReversed))} />;
  const person = e.person?.name ?? "—";
  const dateText = formatDateTime(e.createdAt);

  const eventLink = e.event ? (
    <Link className={cn(INLINE_LINK, TAP_AREA)} to={`/staff/eventos?evento=${e.event.id}`}>
      {e.event.name}
    </Link>
  ) : null;
  const reversalItem = e.reversalOf ? (
    <span className="whitespace-nowrap">
      Estorno · <button type="button" className={cn("press font-medium", INLINE_LINK, TAP_AREA)} onClick={() => onOpenEntry(e.reversalOf!)}>ver original</button>
    </span>
  ) : null;
  const reversedItem = isReversed ? (
    <span className="whitespace-nowrap">
      Estornado
      {e.reversedBy && (
        <>
          {" · "}
          <button type="button" className={cn("press font-medium", INLINE_LINK, TAP_AREA)} onClick={() => onOpenEntry(e.reversedBy!)}>
            ver estorno
          </button>
        </>
      )}
    </span>
  ) : null;
  const detailButton = (
    <button type="button" className={cn("press font-medium", INLINE_LINK, TAP_AREA)} onClick={() => onShowDetail(e.id)}>
      ver detalhes
    </button>
  );

  return (
    <TableRow id={`lancamento-${e.id}`} className={cn(highlighted && "bg-accent")} data-highlighted={highlighted || undefined}>
      <TableCell className="num hidden text-sm text-muted-foreground md:table-cell">{dateText}</TableCell>
      <TableCell className="hidden max-w-[12rem] font-semibold break-words whitespace-normal text-foreground sm:table-cell">{person}</TableCell>
      <TableCell className="num hidden text-right whitespace-nowrap sm:table-cell">{amount}</TableCell>
      <TableCell className="w-full max-w-0 whitespace-normal">
        {/* Celular: pessoa e valor na primeira linha; tipo e moeda na segunda. */}
        <div className="flex items-baseline justify-between gap-3 sm:hidden">
          <span className="min-w-0 font-semibold break-words text-foreground">{person}</span>
          <span className="shrink-0">{amount}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground sm:hidden">
          <span className={cn("font-medium", isReversal ? "text-destructive" : "text-foreground")}>{maintenance ? "Ajuste da manutenção" : label}</span>
          {" · "}
          {CURRENCY_LABELS[e.currency]}
        </p>
        {/* A descrição corta em duas linhas; o texto inteiro está no "ver detalhes". */}
        <p className={cn("mt-0.5 line-clamp-2 font-medium break-words", isReversed && "text-muted-foreground line-through")}>{e.memo ?? label}</p>
        {/* Abaixo de md: data, evento, autor e vínculos na mesma linha. Acima, a coluna cuida disso e sobram só os vínculos. */}
        <MetaLine className="mt-1 text-xs break-words text-muted-foreground md:hidden" items={[dateText, eventLink, author, reversalItem, reversedItem, detailButton]} />
        <MetaLine className="mt-1 hidden text-xs text-muted-foreground md:flex" items={[reversalItem, reversedItem, detailButton]} />
      </TableCell>
      <TableCell className="hidden md:table-cell">
        {e.event ? <Link className={cn("text-sm font-medium", INLINE_LINK, TAP_AREA)} to={`/staff/eventos?evento=${e.event.id}`}>{e.event.name}</Link> : <span className="text-sm text-muted-foreground">—</span>}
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
        <TableCell className="hidden max-w-[9rem] truncate text-sm md:table-cell">
          <span className={cn(e.author ? "text-foreground" : "text-muted-foreground")}>{author}</span>
        </TableCell>
      )}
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
              "press flex min-h-11 items-center rounded-full px-3 text-xs font-medium transition-colors md:min-h-0 md:px-2.5 md:py-1",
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
