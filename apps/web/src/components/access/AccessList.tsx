import { accessSummary } from "@albion-hub/shared";
import { Search, X } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, Panel } from "@/components/display";
import type { AccessPerson } from "@/lib/access";
import { personName } from "@/lib/access";
import { cn } from "@/lib/utils";

interface AccessListProps {
  /** `null` enquanto carrega. */
  people: AccessPerson[] | null;
  error: string | null;
  query: string;
  onQuery: (value: string) => void;
  selectedId: string | null;
  meId: string;
  hrefFor: (id: string) => string;
  onRetry: () => void;
  /** Para o empty state: ninguém entrou no painel ainda. */
  totalPeople: number;
}

/** Lista de pessoas da tela Acessos: busca por nick ou usuário e o resumo de acesso de cada uma. */
export function AccessList({ people, error, query, onQuery, selectedId, meId, hrefFor, onRetry, totalPeople }: AccessListProps) {
  const count = people?.length ?? 0;
  return (
    <Panel
      title="Pessoas"
      titleId="access-list-title"
      action={people && <span className="text-sm text-muted-foreground">{query ? `${count} de ${totalPeople}` : `${totalPeople} no painel`}</span>}
    >
      <div className="border-b p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Nick ou usuário do Discord"
            aria-label="Buscar pessoa por nick ou usuário do Discord"
            className="h-11 pl-9 md:h-9 [&::-webkit-search-cancel-button]:appearance-none"
          />
        </div>
      </div>

      {error && (
        <div role="alert" className="m-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
            Tentar de novo
          </Button>
        </div>
      )}

      {!people && !error && (
        <div role="status" className="space-y-2 p-4">
          <span className="sr-only">Carregando pessoas…</span>
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      )}

      {people && people.length === 0 && !query && (
        <div className="p-4">
          <EmptyState icon={<Search />} title="Nenhuma pessoa no painel ainda." description="Quem entra pelo Discord aparece aqui, e você ajusta o acesso dela." />
        </div>
      )}

      {people && people.length === 0 && query && (
        <div className="p-4">
          <EmptyState
            icon={<Search />}
            title={`Ninguém com “${query.trim()}”.`}
            description="Busque pelo nick do jogo ou pelo usuário do Discord. Acento e maiúscula não importam."
            action={
              <Button variant="outline" size="sm" onClick={() => onQuery("")}>
                <X />
                Limpar busca
              </Button>
            }
          />
        </div>
      )}

      {people && people.length > 0 && (
        <ul className="divide-y md:max-h-[calc(100dvh-13rem)] md:overflow-y-auto" aria-labelledby="access-list-title">
          {people.map((p) => {
            const active = p.id === selectedId;
            const summary = accessSummary({ roles: p.roles, capabilities: p.capabilities });
            return (
              <li key={p.id}>
                <Link
                  to={hrefFor(p.id)}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "press flex min-h-11 items-center gap-3 px-4 py-2.5 transition-colors duration-150 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset motion-reduce:transition-none",
                    active && "bg-accent",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {personName(p)}
                      {p.id === meId && <span className="ml-2 rounded-full bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">você</span>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">@{p.discordUsername}</span>
                  </span>
                  <span className="shrink-0 text-right text-sm text-muted-foreground">{summary.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
