import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import type { EventDto } from "@albion-hub/shared";
import { fetchEventBoard } from "@/api/events";
import { EventCode } from "@/components/events";
import { MemberPicker } from "@/components/StaffWithdrawDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { periodShortcut, type PeriodShortcut } from "@/lib/guild-ledger-filters";
import { cn } from "@/lib/utils";

/**
 * Peças de filtro compartilhadas pelas telas com recorte no endereço (extrato da guilda, TASK-099, e página
 * de levas, TASK-103): campos de pessoa, evento e período, menus em popover no desktop e o cabeçalho que
 * recolhe os filtros no celular. Cada tela decide quais peças usa e quais filtros existem.
 */

export interface ChosenPerson {
  id: string;
  name: string;
}

export interface ChosenEvent {
  id: string;
  name: string;
  code: string;
}

const SHORTCUTS: { id: PeriodShortcut; label: string }[] = [
  { id: "hoje", label: "Hoje" },
  { id: "7dias", label: "7 dias" },
  { id: "30dias", label: "30 dias" },
];

/** Gatilho de menu: altura de controle de desktop e rótulo truncado quando o nome escolhido é longo. */
export const TRIGGER_CLASS = "press h-9 max-w-64 min-w-0";

export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

/**
 * Menu de filtro no desktop: um botão que abre um popover. `children` recebe `close`, para o conteúdo
 * fechar o menu quando a escolha termina (Escape também fecha e devolve o foco ao gatilho).
 */
export function FilterPopover({ label, ariaLabel, width, children }: { label: string; ariaLabel?: string; width: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={TRIGGER_CLASS} aria-label={ariaLabel}>
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className={width}>{children(() => setOpen(false))}</PopoverContent>
    </Popover>
  );
}

export function ClearFiltersButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:h-9 md:min-h-9" onClick={onClick}>
      <X />
      Limpar filtros
    </Button>
  );
}

/** Cabeçalho do painel recolhido no celular: botão "Filtros" com a contagem e "Limpar filtros" ao lado. */
export function MobileFiltersToggle({
  expanded,
  panelId,
  activeCount,
  onToggle,
  onClear,
}: {
  expanded: boolean;
  panelId: string;
  activeCount: number;
  onToggle: () => void;
  onClear: () => void;
}) {
  return (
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
      {activeCount > 0 && <ClearFiltersButton onClick={onClear} />}
    </div>
  );
}

/** "21/12 a 28/12", "desde 21/12", "até 28/12"; sem período, nada. Datas cruas da URL aparecem como estão. */
export function periodLabel(from: string | null, to: string | null): string | null {
  const short = (day: string) => {
    const [, month, dayOfMonth] = day.split("-");
    return month && dayOfMonth ? `${dayOfMonth}/${month}` : day;
  };
  if (from && to) return from === to ? short(from) : `${short(from)} a ${short(to)}`;
  if (from) return `desde ${short(from)}`;
  if (to) return `até ${short(to)}`;
  return null;
}

/** Atalhos e datas De/Até. Compartilhado pelo popover (desktop) e pela lista do celular. */
export function PeriodFields({ from, to, onChange }: { from: string | null; to: string | null; onChange: (patch: { from?: string | null; to?: string | null }) => void }) {
  const hasPeriod = !!(from || to);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de período">
        {SHORTCUTS.map((shortcut) => (
          <Button key={shortcut.id} type="button" variant="outline" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={() => onChange({ ...periodShortcut(shortcut.id, new Date()) })}>
            {shortcut.label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1 text-xs text-muted-foreground">
          De
          <Input type="date" className="min-h-11 md:min-h-9" value={from ?? ""} onChange={(e) => onChange({ from: e.target.value || null })} />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Até
          <Input type="date" className="min-h-11 md:min-h-9" value={to ?? ""} onChange={(e) => onChange({ to: e.target.value || null })} />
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
export function PersonSearch({ person, onPick, onDone }: { person: ChosenPerson | null; onPick: (person: ChosenPerson | null) => void; onDone?: () => void }) {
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

/**
 * Evento por nome ou código. A lista vem da mesma Central de eventos; o filtro guarda só o id. `allow` limita
 * quais eventos a busca oferece (quem não é staff só vê os próprios); o que não entra na lista não é buscável.
 */
export function EventSearch({
  event,
  onPick,
  onDone,
  allow,
}: {
  event: ChosenEvent | null;
  onPick: (event: ChosenEvent | null) => void;
  onDone?: () => void;
  allow?: (event: EventDto) => boolean;
}) {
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

  const pool = events && allow ? events.filter(allow) : events;
  const found = term.length >= 2 && pool ? pool.filter((e) => e.name.toLowerCase().includes(term) || e.code.toLowerCase().includes(term)).slice(0, 6) : [];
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
      ) : !pool ? (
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
