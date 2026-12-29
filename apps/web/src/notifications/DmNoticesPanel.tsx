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
        <p id={descId} className="text-muted-foreground">
          Mensagem no seu privado do Discord quando a staff decide o seu saque (aprovado, recusado ou pago) e quando o seu pedido da loja muda de situação.
        </p>

        {state.status === "loading" ? (
          <div className="flex items-center justify-between gap-3" aria-busy="true" aria-live="polite">
            <Skeleton className="h-4 w-48" />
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
            <span id={labelId} className="font-medium">
              {state.enabled ? "Ligados" : "Desligados"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={state.enabled}
              aria-labelledby={labelId}
              aria-describedby={descId}
              disabled={state.saving}
              onClick={() => void toggle(state.enabled)}
              className={cn(
                "press relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none",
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

        {state.status === "ready" && state.saving ? (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            Salvando…
          </p>
        ) : null}
        {state.status === "ready" && state.saveError ? (
          <p role="alert" className="text-xs text-destructive">
            Não foi possível salvar: {state.saveError} A sua escolha voltou ao que estava.
          </p>
        ) : null}
      </div>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        Continua chegando mesmo desligado: o convite para entrar na call e as boas-vindas, porque são avisos de operação da guilda.
      </p>
    </Panel>
  );
}
