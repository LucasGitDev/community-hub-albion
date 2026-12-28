import { useId } from "react";
import { LEDGER_ENTRY_KIND_LABELS, LEDGER_ENTRY_KINDS, type LedgerCurrencyFilter, type LedgerEntryKind } from "@albion-hub/shared";
import { CurrencyFilterTabs } from "@/components/ledger";
import { ClearFiltersButton, EventSearch, FilterField, FilterPopover, MobileFiltersToggle, PeriodFields, PersonSearch, periodLabel, type ChosenEvent, type ChosenPerson } from "@/components/filter-controls";
import { countActiveFilters, type LedgerFilters } from "@/lib/guild-ledger-filters";
import { cn } from "@/lib/utils";

export type { ChosenEvent, ChosenPerson } from "@/components/filter-controls";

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

/**
 * Filtros do Extrato da guilda (TASK-099). No desktop, uma barra só: Pessoa, Tipo, Moeda, Período e Evento,
 * com os menus em popover (Escape fecha e devolve o foco ao gatilho). No celular, um botão "Filtros" abre o
 * mesmo conteúdo em lista. Todo controle tem alvo de 44px no celular. As peças comuns moram em filter-controls.
 */
export function GuildLedgerFilters({ filters, onChange, onClear, person, event, onPickPerson, onPickEvent, expanded, onToggle }: Props) {
  const activeCount = countActiveFilters(filters);
  const panelId = useId();

  return (
    <section aria-label="Filtros do extrato" className="rounded-xl border bg-card">
      <MobileFiltersToggle expanded={expanded} panelId={panelId} activeCount={activeCount} onToggle={onToggle} onClear={onClear} />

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
              <PeriodFields from={filters.from} to={filters.to} onChange={onChange} />
            </FilterField>
            <FilterField label="Evento">
              <EventSearch event={event} onPick={onPickEvent} />
            </FilterField>
          </>
        )}
      </div>

      <div className="hidden flex-wrap items-center gap-2 p-2 md:flex">
        <FilterPopover label={person ? `Pessoa: ${person.name}` : "Pessoa"} ariaLabel={person ? `Pessoa: ${person.name}` : undefined} width="w-80">
          {(close) => <PersonSearch person={person} onPick={onPickPerson} onDone={close} />}
        </FilterPopover>
        <FilterPopover label={kindsLabel(filters.kinds)} width="w-[26rem]">
          {() => <KindChecklist kinds={filters.kinds} onChange={(kinds) => onChange({ kinds })} />}
        </FilterPopover>
        <CurrencyFilterTabs value={filters.currency as LedgerCurrencyFilter} onChange={(currency) => onChange({ currency })} />
        <FilterPopover label={periodLabel(filters.from, filters.to) ?? "Período"} ariaLabel={`Período${periodLabel(filters.from, filters.to) ? `: ${periodLabel(filters.from, filters.to)}` : ""}`} width="w-80">
          {() => <PeriodFields from={filters.from} to={filters.to} onChange={onChange} />}
        </FilterPopover>
        <FilterPopover label={event ? `Evento: ${event.name}` : "Evento"} width="w-96">
          {(close) => <EventSearch event={event} onPick={onPickEvent} onDone={close} />}
        </FilterPopover>
        {activeCount > 0 && (
          <div className="ml-auto">
            <ClearFiltersButton onClick={onClear} />
          </div>
        )}
      </div>
    </section>
  );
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
