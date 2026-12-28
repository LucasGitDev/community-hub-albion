import { useEffect, useId, useState } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { LEDGER_ENTRY_KIND_LABELS, LEDGER_ENTRY_KINDS, type EventDto, type LedgerCurrencyFilter, type LedgerEntryKind } from "@albion-hub/shared";
import { fetchEventBoard } from "@/api/events";
import { CurrencyFilterTabs } from "@/components/ledger";
import { EventCode } from "@/components/events";
import { MemberPicker } from "@/components/StaffWithdrawDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { contarFiltros, periodoAtalho, type AtalhoPeriodo, type FiltrosExtrato } from "@/lib/guild-ledger-filters";
import { cn } from "@/lib/utils";

export interface PessoaEscolhida {
  id: string;
  name: string;
}

export interface EventoEscolhido {
  id: string;
  name: string;
  code: string;
}

interface Props {
  filtros: FiltrosExtrato;
  onChange: (patch: Partial<FiltrosExtrato>) => void;
  onClear: () => void;
  pessoa: PessoaEscolhida | null;
  evento: EventoEscolhido | null;
  onPickPessoa: (pessoa: PessoaEscolhida | null) => void;
  onPickEvento: (evento: EventoEscolhido | null) => void;
  /** Mostra o painel no celular. No desktop ele aparece sempre. */
  expanded: boolean;
  onToggle: () => void;
}

const ATALHOS: { id: AtalhoPeriodo; label: string }[] = [
  { id: "hoje", label: "Hoje" },
  { id: "7dias", label: "7 dias" },
  { id: "30dias", label: "30 dias" },
];

/**
 * Filtros do Extrato da guilda (TASK-099). No celular ficam recolhidos atrás de um botão que diz quantos
 * estão ativos; no desktop, sempre à vista. Todo controle com alvo de 44px no celular.
 */
export function GuildLedgerFilters({ filtros, onChange, onClear, pessoa, evento, onPickPessoa, onPickEvento, expanded, onToggle }: Props) {
  const ativos = contarFiltros(filtros);
  const panelId = useId();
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
          {ativos > 0 && <span className="num rounded-full bg-foreground px-2 py-0.5 text-xs text-background">{ativos}</span>}
          <ChevronDown className={cn("size-4 transition-transform duration-200", expanded && "rotate-180")} aria-hidden />
        </button>
        {ativos > 0 && <LimparButton onClear={onClear} />}
      </div>

      <div id={panelId} className={cn("grid gap-5 p-4 md:grid-cols-2 xl:grid-cols-3", !expanded && "hidden md:grid")}>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Pessoa</p>
          <PessoaFiltro pessoa={pessoa} onPick={onPickPessoa} />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-muted-foreground">Tipo</legend>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {LEDGER_ENTRY_KINDS.map((kind) => {
              const marcado = filtros.tipos.includes(kind);
              return (
                <label key={kind} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm md:min-h-7">
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={marcado}
                    onChange={() => onChange({ tipos: marcado ? filtros.tipos.filter((t) => t !== kind) : [...filtros.tipos, kind as LedgerEntryKind] })}
                  />
                  {LEDGER_ENTRY_KIND_LABELS[kind]}
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Moeda</p>
          <CurrencyFilterTabs value={filtros.moeda as LedgerCurrencyFilter} onChange={(moeda) => onChange({ moeda })} />
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Período (horário de Brasília)</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de período">
            {ATALHOS.map((atalho) => (
              <Button key={atalho.id} type="button" variant="outline" size="sm" className="press min-h-11 md:min-h-8" onClick={() => onChange(periodoAtalho(atalho.id, new Date()))}>
                {atalho.label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs text-muted-foreground">
              De
              <Input type="date" className="min-h-11 md:min-h-9" value={filtros.de ?? ""} onChange={(e) => onChange({ de: e.target.value || null })} />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              Até
              <Input type="date" className="min-h-11 md:min-h-9" value={filtros.ate ?? ""} onChange={(e) => onChange({ ate: e.target.value || null })} />
            </label>
          </div>
        </div>

        <div className="space-y-2 md:col-span-2 xl:col-span-3">
          <p className="text-xs font-medium text-muted-foreground">Evento</p>
          <EventoFiltro evento={evento} onPick={onPickEvento} />
        </div>
      </div>

      {ativos > 0 && (
        <div className="hidden justify-end border-t px-4 py-3 md:flex">
          <LimparButton onClear={onClear} />
        </div>
      )}
    </section>
  );
}

function LimparButton({ onClear }: { onClear: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:min-h-8" onClick={onClear}>
      <X />
      Limpar filtros
    </Button>
  );
}

/** Pessoa escolhida mostra o nome e deixa trocar ou tirar; sem escolha, abre a mesma busca da staff nos saques. */
function PessoaFiltro({ pessoa, onPick }: { pessoa: PessoaEscolhida | null; onPick: (pessoa: PessoaEscolhida | null) => void }) {
  const [buscando, setBuscando] = useState(false);
  if (pessoa && !buscando) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <span className="min-w-0 break-words font-medium">{pessoa.name}</span>
        <span className="flex shrink-0 gap-1">
          <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:min-h-8" onClick={() => setBuscando(true)}>
            Trocar
          </Button>
          <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:min-h-8" aria-label={`Tirar ${pessoa.name} do filtro`} onClick={() => onPick(null)}>
            <X />
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <MemberPicker
        onPick={(member) => {
          onPick(member);
          setBuscando(false);
        }}
      />
      {pessoa && (
        <Button type="button" variant="ghost" size="sm" className="press min-h-11 md:min-h-8" onClick={() => setBuscando(false)}>
          Manter {pessoa.name}
        </Button>
      )}
    </div>
  );
}

/** Evento por nome ou código. A lista vem da mesma Central de eventos; o filtro guarda só o id. */
function EventoFiltro({ evento, onPick }: { evento: EventoEscolhido | null; onPick: (evento: EventoEscolhido | null) => void }) {
  const [busca, setBusca] = useState("");
  const [eventos, setEventos] = useState<EventDto[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const termo = busca.trim().toLowerCase();

  useEffect(() => {
    if (termo.length < 2 || eventos) return;
    let vivo = true;
    fetchEventBoard()
      .then((board) => vivo && setEventos(board.events))
      .catch(() => vivo && setErro("Não foi possível carregar os eventos para buscar."));
    return () => {
      vivo = false;
    };
  }, [termo, eventos]);

  if (evento) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-words font-medium">{evento.name}</span>
          <EventCode code={evento.code} className="text-xs text-muted-foreground" />
        </span>
        <Button type="button" variant="ghost" size="sm" className="press min-h-11 shrink-0 md:min-h-8" aria-label={`Tirar ${evento.name} do filtro`} onClick={() => onPick(null)}>
          <X />
          Tirar
        </Button>
      </div>
    );
  }

  const achados = termo.length >= 2 && eventos ? eventos.filter((e) => e.name.toLowerCase().includes(termo) || e.code.toLowerCase().includes(termo)).slice(0, 6) : [];
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar evento por nome ou código"
          aria-label="Buscar evento"
          className="min-h-11 pl-9 md:min-h-9"
        />
      </div>
      {termo.length < 2 ? (
        <p className="text-xs text-muted-foreground">Digite pelo menos duas letras do nome ou do código.</p>
      ) : erro ? (
        <p role="alert" className="text-xs text-destructive">
          {erro}
        </p>
      ) : !eventos ? (
        <p className="text-xs text-muted-foreground">Procurando…</p>
      ) : achados.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhum evento com esse nome ou código.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {achados.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                className="press flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => onPick({ id: e.id, name: e.name, code: e.code })}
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
