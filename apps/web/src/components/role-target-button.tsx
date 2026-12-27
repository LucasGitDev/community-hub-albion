import { Button } from "@/components/ui/button";
import type { RoleView } from "@/lib/events";
import { cn } from "@/lib/utils";

/**
 * Destino de uma role na linha do inscrito (TASK-067). Indisponível continua focável
 * (`aria-disabled`, não `disabled`) e o motivo entra no próprio rótulo: leitor de tela, toque e
 * teclado leem o mesmo texto, sem depender de hover ou de tooltip. Clique, Enter e Espaço não
 * chamam `onMove`.
 */
export function RoleTargetButton({ role, unavailableReason, onMove }: { role: RoleView; unavailableReason?: string; onMove: () => void }) {
  const unavailable = unavailableReason !== undefined;

  return (
    <Button
      variant="outline"
      size="xs"
      aria-disabled={unavailable ? true : undefined}
      className={cn(
        unavailable &&
          "aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground aria-disabled:hover:bg-background aria-disabled:hover:text-muted-foreground aria-disabled:active:transform-none dark:aria-disabled:hover:bg-input/30",
      )}
      onClick={unavailable ? undefined : onMove}
    >
      → {role.name}
      {unavailable && <span> · {unavailableReason}</span>}
    </Button>
  );
}
