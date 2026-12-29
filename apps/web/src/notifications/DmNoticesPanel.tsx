import { useId } from "react";
import { Panel } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useDmNotices } from "./api";

/**
 * "Avisos no privado" em Meu perfil (TASK-109, decisão 4). Um interruptor que liga e desliga os avisos de saque e de
 * pedido da loja. Salva na hora; se o servidor recusar, a chave volta ao que estava e a falha aparece na caixa.
 * O texto diz o que continua chegando: convocação para a call e boas-vindas são operacionais.
 */
export function DmNoticesPanel() {
  const { state, reload, toggle } = useDmNotices();
  const labelId = useId();
  const descId = useId();

  return (
    <Panel title="Avisos no privado" titleId="dm-notices">
      <div className="space-y-3 p-4 text-sm">
        {state.status === "loading" ? (
          <div className="flex items-center justify-between gap-3" aria-busy="true" aria-live="polite">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-6 w-11 rounded-full" />
          </div>
        ) : state.status === "error" ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
            <p className="text-destructive">{state.message}</p>
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              Tentar de novo
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <span id={labelId} className="font-medium">
                Receber avisos no privado
              </span>
              <span className="block text-xs text-muted-foreground" aria-live="polite">
                {state.saving ? "Salvando…" : state.enabled ? "Ligados" : "Desligados"}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.enabled}
              aria-labelledby={labelId}
              aria-describedby={descId}
              aria-disabled={state.saving || undefined}
              onClick={() => void toggle(state.enabled, state.saving)}
              className={cn(
                "press relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border after:absolute after:-inset-2.5 after:content-[''] transition-colors duration-150 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
                state.saving && "cursor-wait opacity-60",
                state.enabled ? "border-primary bg-primary" : "border-input bg-muted",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "block size-5 rounded-full bg-background shadow-sm transition-transform duration-150 ease-out motion-reduce:transition-none",
                  state.enabled ? "translate-x-5" : "translate-x-0.5",
                )}
              />
            </button>
          </div>
        )}

        <p id={descId} className="text-muted-foreground">
          Mensagem no seu privado do Discord quando a staff decide o seu saque e quando o seu pedido da loja muda de situação.
        </p>

        {state.status === "ready" && state.saveError ? (
          <p role="alert" className="text-xs text-destructive">
            {state.saveError.replace(/\.?$/, ".")} Sua escolha voltou ao que estava.
          </p>
        ) : null}
      </div>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        Continua chegando mesmo desligado: o convite para a call e as boas-vindas.
      </p>
    </Panel>
  );
}
