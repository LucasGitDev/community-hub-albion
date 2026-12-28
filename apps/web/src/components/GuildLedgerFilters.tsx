import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { LEDGER_ENTRY_KIND_LABELS, LEDGER_ENTRY_KINDS, type EventDto, type LedgerCurrencyFilter, type LedgerEntryKind } from "@albion-hub/shared";
import { fetchEventBoard } from "@/api/events";
import { CurrencyFilterTabs } from "@/components/ledger";
import { EventCode } from "@/components/events";
import { MemberPicker } from "@/components/StaffWithdrawDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { countActiveFilters, periodShortcut, type LedgerFilters, type PeriodShortcut } from "@/lib/guild-ledger-filters";
import { cn } from "@/lib/utils";

export interface ChosenPerson {
  id: string;
  name: string;
}

export interface ChosenEvent {
  id: string;
  name: string;
  code: string;
}

interface Props {
  filters: LedgerFilters;
  onChange: (patch: Partial<LedgerFilters>) => void;
  onClear: () => void;
  person: ChosenPerson | null;
  event: ChosenEvent | null;
  onPickPerson: (person: ChosenPerson | null) => void;
  onPickEvent: (event: ChosenEvent | null) => void;
  /** Celular: painel recolhido atrás de "Filtros". No desktop a barra aparece sempre. */
  expanded: boolean;
  onToggle: () => void;
}

const SHORTCUTS: { id: PeriodShortcut; label: string }[] = [
  { id: "hoje", label: "Hoje" },
  { id: "7dias", label: "7 dias" },
  { id: "30dias", label: "30 dias" },
];

/**
 * Filtros do Extrato da guilda (TASK-099). No desktop, uma barra só: Pessoa, Tipo, Moeda, Período e Evento,
 * com os menus em popover (Escape fecha e devolve o foco ao gatilho). No celular, um botão "Filtros" abre o
 * mesmo conteúdo em lista. Todo controle tem alvo de 44px no celular.
 */
export function GuildLedgerFilters({ filters, onChange, onClear, person, event, onPickPerson, onPickEvent, expanded, onToggle }: Props) {
  const activeCount = countActiveFilters(filters);
  const panelId = useId();
  const clearButton = (
    <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-9 md:min-h-9" onClick={onClear}>
      <X />
      Limpar filtros
    </Button>
  );

  return (
    <section aria-label="Filtros do extrato" className="rounded-xl border bg-card">
      <div className="flex items-center justify-between gap-3 px-4 py-3 md:hidden">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          className="press flex min-h-11 items-center gap-2 rounded-md px-1 text-sm font-medium"
        >
          <SlidersHorizontal className="size-4" aria-hidden />
          Filtros
          {activeCount > 0 && <span className="num rounded-full bg-foreground px-2 py-0.5 text-xs text-background">{activeCount}</span>}
          <ChevronDown className={cn("size-4 transition-transform duration-200 motion-reduce:transition-none", expanded && "rotate-180")} aria-hidden />
        </button>
        {activeCount > 0 && clearButton}
      </div>

      {/* Sempre no DOM: o botão aponta para ele (aria-controls) mesmo com o painel recolhido. */}
      <div id={panelId} className={cn("space-y-5 border-t p-4 md:hidden", !expanded && "hidden")}>
        {expanded && (
          <>
          <FilterField label="Pessoa">
            <PersonSearch person={person} onPick={onPickPerson} />
          </FilterField>
          <FilterField label="Tipo">
            <KindChips kinds={filters.kinds} onChange={(kinds) => onChange({ kinds })} />
          </FilterField>
          <FilterField label="Moeda">
            <CurrencyFilterTabs value={filters.currency as LedgerCurrencyFilter} onChange={(currency) => onChange({ currency })} />
          </FilterField>
          <FilterField label="Período (horário de Brasília)">
            <PeriodFields filters={filters} onChange={onChange} />
          </FilterField>
          <FilterField label="Evento">
            <EventSearch event={event} onPick={onPickEvent} />
          </FilterField>
          </>
        )}
      </div>

      <div className="hidden flex-wrap items-center gap-2 p-2 md:flex">
        <PersonMenu person={person} onPick={onPickPerson} />
        <KindMenu kinds={filters.kinds} onChange={(kinds) => onChange({ kinds })} />
        <CurrencyFilterTabs value={filters.currency as LedgerCurrencyFilter} onChange={(currency) => onChange({ currency })} />
        <PeriodMenu filters={filters} onChange={onChange} />
        <EventMenu event={event} onPick={onPickEvent} />
        {activeCount > 0 && <div className="ml-auto">{clearButton}</div>}
      </div>
    </section>
  );
}

function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

/** Gatilho de menu: altura de controle de desktop e rótulo truncado quando o nome escolhido é longo. */
const TRIGGER_CLASS = "press h-9 max-w-64 min-w-0";

function PersonMenu({ person, onPick }: { person: ChosenPerson | null; onPick: (person: ChosenPerson | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={TRIGGER_CLASS} aria-label={person ? `Pessoa: ${person.name}` : undefined}>
          <span className="truncate">{person ? `Pessoa: ${person.name}` : "Pessoa"}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <PersonSearch person={person} onPick={onPick} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function KindMenu({ kinds, onChange }: { kinds: LedgerEntryKind[]; onChange: (kinds: LedgerEntryKind[]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={TRIGGER_CLASS}>
          <span className="truncate">{kindsLabel(kinds)}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[26rem]">
        <KindChecklist kinds={kinds} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

function PeriodMenu({ filters, onChange }: { filters: LedgerFilters; onChange: (patch: Partial<LedgerFilters>) => void }) {
  const [open, setOpen] = useState(false);
  const label = periodLabel(filters.from, filters.to);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={TRIGGER_CLASS} aria-label={`Período${label ? `: ${label}` : ""}`}>
          <span className="truncate">{label ?? "Período"}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <PeriodFields filters={filters} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

function EventMenu({ event, onPick }: { event: ChosenEvent | null; onPick: (event: ChosenEvent | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={TRIGGER_CLASS}>
          <span className="truncate">{event ? `Evento: ${event.name}` : "Evento"}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96">
        <EventSearch event={event} onPick={onPick} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** "21/12 a 28/12", "desde 21/12", "até 28/12"; sem período, nada. Datas cruas da URL aparecem como estão. */
function periodLabel(from: string | null, to: string | null): string | null {
  const short = (day: string) => {
    const [, month, dayOfMonth] = day.split("-");
    return month && dayOfMonth ? `${dayOfMonth}/${month}` : day;
  };
  if (from && to) return from === to ? short(from) : `${short(from)} a ${short(to)}`;
  if (from) return `desde ${short(from)}`;
  if (to) return `até ${short(to)}`;
  return null;
}

/** Tipos em lista marcável (desktop). Checkbox nativo: rótulo e estado para leitor de tela. */
function KindChecklist({ kinds, onChange }: { kinds: LedgerEntryKind[]; onChange: (kinds: LedgerEntryKind[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-medium text-muted-foreground">Tipo de lançamento</legend>
      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
        {LEDGER_ENTRY_KINDS.map((kind) => {
          const checked = kinds.includes(kind);
          return (
            <label key={kind} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent">
              <input type="checkbox" className="size-4 accent-foreground" checked={checked} onChange={() => onChange(toggleKind(kinds, kind))} />
              {LEDGER_ENTRY_KIND_LABELS[kind]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Tipos em chips que quebram linha (celular). Cada chip é um botão de alvo 44px com estado `aria-pressed`. */
function KindChips({ kinds, onChange }: { kinds: LedgerEntryKind[]; onChange: (kinds: LedgerEntryKind[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Tipo de lançamento">
      {LEDGER_ENTRY_KINDS.map((kind) => {
        const pressed = kinds.includes(kind);
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(toggleKind(kinds, kind))}
            className="press min-h-11 rounded-full border px-3.5 text-sm text-muted-foreground aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
          >
            {LEDGER_ENTRY_KIND_LABELS[kind]}
          </button>
        );
      })}
    </div>
  );
}

/** "Tipo" sem escolha; "Tipo: Estorno" com um; "Tipo: Estorno +1" com mais. */
function kindsLabel(kinds: LedgerEntryKind[]): string {
  if (kinds.length === 0) return "Tipo";
  const extra = kinds.length > 1 ? ` +${kinds.length - 1}` : "";
  return `Tipo: ${LEDGER_ENTRY_KIND_LABELS[kinds[0]!]}${extra}`;
}

function toggleKind(kinds: LedgerEntryKind[], kind: LedgerEntryKind): LedgerEntryKind[] {
  return kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind];
}

/** Atalhos e datas De/Até. Compartilhado pelo popover (desktop) e pela lista do celular. */
function PeriodFields({ filters, onChange }: { filters: LedgerFilters; onChange: (patch: Partial<LedgerFilters>) => void }) {
  const hasPeriod = !!(filters.from || filters.to);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de período">
        {SHORTCUTS.map((shortcut) => (
          <Button key={shortcut.id} type="button" variant="outline" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={() => onChange(periodShortcut(shortcut.id, new Date()))}>
            {shortcut.label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1 text-xs text-muted-foreground">
          De
          <Input type="date" className="min-h-11 md:min-h-9" value={filters.from ?? ""} onChange={(e) => onChange({ from: e.target.value || null })} />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Até
          <Input type="date" className="min-h-11 md:min-h-9" value={filters.to ?? ""} onChange={(e) => onChange({ to: e.target.value || null })} />
        </label>
      </div>
      {hasPeriod && (
        <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={() => onChange({ from: null, to: null })}>
          Limpar período
        </Button>
      )}
    </div>
  );
}

/**
 * Pessoa escolhida mostra o nome e deixa trocar ou tirar; sem escolha, a busca da staff. A busca não ganha foco
 * quando a página abre (autoFocus=false no MemberPicker). Abrir o menu põe o foco no campo, e isso é o esperado.
 */
function PersonSearch({ person, onPick, onDone }: { person: ChosenPerson | null; onPick: (person: ChosenPerson | null) => void; onDone?: () => void }) {
  const [changing, setChanging] = useState(false);
  if (person && !changing) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <span className="min-w-0 break-words font-medium">{person.name}</span>
        <span className="flex shrink-0 gap-1">
          <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={() => setChanging(true)}>
            Trocar
          </Button>
          <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-8 md:min-h-8" aria-label={`Tirar ${person.name} do filtro`} onClick={() => onPick(null)}>
            <X />
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <MemberPicker
        autoFocus={false}
        onPick={(member) => {
          onPick(member);
          setChanging(false);
          onDone?.();
        }}
      />
      {person && (
        <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={() => setChanging(false)}>
          Manter {person.name}
        </Button>
      )}
    </div>
  );
}

/** Evento por nome ou código. A lista vem da mesma Central de eventos; o filtro guarda só o id. */
function EventSearch({ event, onPick, onDone }: { event: ChosenEvent | null; onPick: (event: ChosenEvent | null) => void; onDone?: () => void }) {
  const [search, setSearch] = useState("");
  const [events, setEvents] = useState<EventDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const term = search.trim().toLowerCase();

  useEffect(() => {
    if (term.length < 2 || events) return;
    let alive = true;
    fetchEventBoard()
      .then((board) => alive && setEvents(board.events))
      .catch(() => alive && setError("Não foi possível carregar os eventos para buscar."));
    return () => {
      alive = false;
    };
  }, [term, events]);

  if (event) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-words font-medium">{event.name}</span>
          <EventCode code={event.code} className="text-xs text-muted-foreground" />
        </span>
        <Button type="button" variant="ghost" size="sm" className="press min-h-11 shrink-0 md:h-8 md:min-h-8" aria-label={`Tirar ${event.name} do filtro`} onClick={() => onPick(null)}>
          <X />
          Tirar
        </Button>
      </div>
    );
  }

  const found = term.length >= 2 && events ? events.filter((e) => e.name.toLowerCase().includes(term) || e.code.toLowerCase().includes(term)).slice(0, 6) : [];
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar evento por nome ou código" aria-label="Buscar evento" className="min-h-11 pl-9 md:min-h-9" />
      </div>
      {term.length < 2 ? (
        <p className="text-xs text-muted-foreground">Digite pelo menos duas letras do nome ou do código.</p>
      ) : error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : !events ? (
        <p className="text-xs text-muted-foreground">Procurando…</p>
      ) : found.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhum evento com esse nome ou código.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {found.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                className="press flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => {
                  onPick({ id: e.id, name: e.name, code: e.code });
                  onDone?.();
                }}
              >
                <span className="min-w-0 break-words font-medium">{e.name}</span>
                <EventCode code={e.code} className="shrink-0 text-xs text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
