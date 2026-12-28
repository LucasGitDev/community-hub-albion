import { Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Peças visuais das listas paginadas por cursor (extrato da guilda, TASK-099, e página de levas, TASK-103):
 * esqueleto da primeira carga, erro com nova tentativa, erro de "Carregar mais" e o rodapé com a contagem.
 * O estado vive em `usePagedList`; aqui só se desenha.
 */

export function ListSkeleton({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <div role="status" className="divide-y" aria-busy>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-6 px-5 py-3.5">
          <Skeleton className="h-4 w-24 motion-reduce:animate-none" />
          <Skeleton className="h-4 flex-1 motion-reduce:animate-none" />
          <Skeleton className="h-4 w-20 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  );
}

/** Erro da primeira carga, com "Tentar de novo" e, quando há filtro, a saída "Limpar filtros". */
export function ListError({ message, onRetry, onClear }: { message: string; onRetry: () => void; onClear?: () => void }) {
  return (
    <div className="space-y-3 p-6 text-center">
      <p role="alert" className="flex items-center justify-center gap-2 text-sm text-destructive">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        {message}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" className="press min-h-11 md:min-h-9" onClick={onRetry}>
          <RefreshCw />
          Tentar de novo
        </Button>
        {onClear && (
          <Button variant="ghost" className="press min-h-11 md:min-h-9" onClick={onClear}>
            Limpar filtros
          </Button>
        )}
      </div>
    </div>
  );
}

/** Faixa de erro da página seguinte: a lista continua na tela, e a faixa oferece tentar de novo. */
export function MoreError({ message, onRetry, loading }: { message: string; onRetry: () => void; loading: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-destructive/40 bg-destructive/10 px-5 py-2.5 text-xs text-destructive">
      <span role="alert" className="min-w-0 flex-1">
        {message}
      </span>
      <Button variant="outline" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={onRetry} disabled={loading}>
        <RefreshCw />
        Tentar de novo
      </Button>
    </div>
  );
}

/** Rodapé: contagem à esquerda e "Carregar mais" à direita, enquanto houver próxima página. */
export function PagedFooter({
  countText,
  hasMore,
  loadingMore,
  loadingText,
  onMore,
}: {
  countText: string;
  hasMore: boolean;
  loadingMore: boolean;
  loadingText: string;
  onMore: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground">
      <span className="num">{countText}</span>
      <span role="status" className="sr-only">
        {loadingMore ? loadingText : ""}
      </span>
      {hasMore && (
        <Button variant="outline" size="sm" className="press min-h-11 md:h-8 md:min-h-8" onClick={onMore} disabled={loadingMore}>
          {loadingMore && <Loader2 className="animate-spin motion-reduce:animate-none" />}
          {loadingMore ? "Carregando…" : "Carregar mais"}
        </Button>
      )}
    </div>
  );
}
