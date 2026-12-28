import { useId } from "react";
import type { EventDto } from "@albion-hub/shared";
import { ClearFiltersButton, EventSearch, FilterField, FilterPopover, MobileFiltersToggle, PeriodFields, PersonSearch, periodLabel, type ChosenEvent, type ChosenPerson } from "@/components/filter-controls";
import { countActiveLootSplitFilters, situationLabel, SITUATION_OPTIONS, type LootSplitFilters as FilterState } from "@/lib/loot-split-filters";
import { cn } from "@/lib/utils";

interface Props {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  onClear: () => void;
  /** Busca de pessoa: só quem lê os membros (staff e admin). O caller não tem essa permissão e não vê o filtro. */
  canPickPerson: boolean;
  person: ChosenPerson | null;
  onPickPerson: (person: ChosenPerson | null) => void;
  event: ChosenEvent | null;
  onPickEvent: (event: ChosenEvent | null) => void;
  /** Quais eventos a busca oferece: o caller só vê os próprios. */
  allowEvent?: (event: EventDto) => boolean;
  expanded: boolean;
  onToggle: () => void;
}

/**
 * Filtros da página de levas (TASK-103): Evento, Pessoa (só staff), Período e Situação. No desktop, uma barra com
 * popovers, como o extrato. No celular, um botão "Filtros" abre a mesma lista, com a situação em chips de 44px.
 */
export function LootSplitFilters({ filters, onChange, onClear, canPickPerson, person, onPickPerson, event, onPickEvent, allowEvent, expanded, onToggle }: Props) {
  const activeCount = countActiveLootSplitFilters(filters);
  const panelId = useId();
  const period = periodLabel(filters.from, filters.to);
  const situation = filters.situation;

  return (
    <section aria-label="Filtros das levas" className="rounded-xl border bg-card">
      <MobileFiltersToggle expanded={expanded} panelId={panelId} activeCount={activeCount} onToggle={onToggle} onClear={onClear} />

      {/* Sempre no DOM: o botão aponta para ele (aria-controls) mesmo com o painel recolhido. */}
      <div id={panelId} className={cn("space-y-5 border-t p-4 md:hidden", !expanded && "hidden")}>
        {expanded && (
          <>
            {canPickPerson && (
              <FilterField label="Pessoa">
                <PersonSearch person={person} onPick={onPickPerson} />
              </FilterField>
            )}
            <FilterField label="Situação">
              <SituationChips value={situation} onChange={(next) => onChange({ situation: next })} />
            </FilterField>
            <FilterField label="Período (horário de Brasília)">
              <PeriodFields from={filters.from} to={filters.to} onChange={onChange} />
            </FilterField>
            <FilterField label="Evento">
              <EventSearch event={event} onPick={onPickEvent} allow={allowEvent} />
            </FilterField>
          </>
        )}
      </div>

      <div className="hidden flex-wrap items-center gap-2 p-2 md:flex">
        <FilterPopover label={event ? `Evento: ${event.name}` : "Evento"} width="w-96">
          {(close) => <EventSearch event={event} onPick={onPickEvent} onDone={close} allow={allowEvent} />}
        </FilterPopover>
        {canPickPerson && (
          <FilterPopover label={person ? `Pessoa: ${person.name}` : "Pessoa"} ariaLabel={person ? `Pessoa: ${person.name}` : undefined} width="w-80">
            {(close) => <PersonSearch person={person} onPick={onPickPerson} onDone={close} />}
          </FilterPopover>
        )}
        <FilterPopover label={period ?? "Período"} ariaLabel={period ? `Período: ${period}` : undefined} width="w-80">
          {() => <PeriodFields from={filters.from} to={filters.to} onChange={onChange} />}
        </FilterPopover>
        <FilterPopover label={situation === "all" ? "Situação" : `Situação: ${situationLabel(situation)}`} width="w-72">
          {(close) => (
            <SituationList
              value={situation}
              onChange={(next) => {
                onChange({ situation: next });
                close();
              }}
            />
          )}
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

/** Situação em lista de escolha única (desktop). Radio nativo: rótulo e estado para leitor de tela. */
function SituationList({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-medium text-muted-foreground">Situação da leva</legend>
      <div className="space-y-0.5">
        {SITUATION_OPTIONS.map((option) => (
          <label key={option.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent">
            <input type="radio" name={name} className="size-4 accent-foreground" checked={value === option.id} onChange={() => onChange(option.id)} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Situação em chips que quebram linha (celular). Cada chip é um botão de 44px com `aria-pressed`. */
function SituationChips({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Situação da leva">
      {SITUATION_OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className="press min-h-11 rounded-full border px-3.5 text-sm text-muted-foreground aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
