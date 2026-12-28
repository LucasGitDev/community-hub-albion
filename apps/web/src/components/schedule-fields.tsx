import type { Ref } from "react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ScheduleDraft } from "@/lib/schedule";
import { cn } from "@/lib/utils";

/**
 * Campos de início e fechamento das inscrições, iguais na criação de evento e no "Mudar horário" (TASK-094).
 * Cada campo tem "Sem horário" ao lado: limpar é um clique, não apagar o texto do `datetime-local`, que no
 * Safari e no Android não limpa direito. O valor é de Brasília (ver `lib/schedule.ts`), e a tela diz isso.
 */
export function ScheduleFields({
  value,
  onChange,
  disabled,
  closeError,
  startsRef,
  className,
}: {
  value: ScheduleDraft;
  onChange: (next: ScheduleDraft) => void;
  disabled?: boolean;
  /** Frase de erro do fechamento (ordem entre os dois). Aparece sob o campo e é lida por leitor de tela. */
  closeError?: string | null;
  /** Foco inicial do diálogo cai no início, o campo que mais se edita. */
  startsRef?: Ref<HTMLInputElement>;
  className?: string;
}) {
  const id = useId();
  const startsId = `${id}-starts`;
  const closeId = `${id}-closes`;
  const noteId = `${id}-note`;

  return (
    <div className={cn("space-y-3", className)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={startsId}>Início previsto</Label>
            <ClearButton label="Início previsto" disabled={disabled || value.startsAt === ""} onClick={() => onChange({ ...value, startsAt: "" })} />
          </div>
          <Input
            ref={startsRef}
            id={startsId}
            type="datetime-local"
            value={value.startsAt}
            disabled={disabled}
            aria-describedby={noteId}
            onChange={(e) => onChange({ ...value, startsAt: e.target.value })}
            className="mt-1.5 h-11 sm:h-9"
          />
        </div>
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={closeId}>Fechamento das inscrições</Label>
            <ClearButton label="Fechamento das inscrições" disabled={disabled || value.signupsCloseAt === ""} onClick={() => onChange({ ...value, signupsCloseAt: "" })} />
          </div>
          <Input
            id={closeId}
            type="datetime-local"
            value={value.signupsCloseAt}
            disabled={disabled}
            aria-invalid={closeError ? true : undefined}
            aria-describedby={closeError ? `${closeId}-error ${noteId}` : noteId}
            onChange={(e) => onChange({ ...value, signupsCloseAt: e.target.value })}
            className="mt-1.5 h-11 sm:h-9"
          />
          {closeError && (
            <p id={`${closeId}-error`} className="mt-1.5 text-sm font-medium text-destructive">
              {closeError}
            </p>
          )}
        </div>
      </div>
      <p id={noteId} className="text-sm text-muted-foreground">
        Horário de Brasília. Deixe em branco para não marcar.
      </p>
    </div>
  );
}

/** "Sem horário" ao lado de cada campo. Alvo de 44px no celular, como os demais botões do painel. */
function ClearButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="-mr-2 h-11 px-2 sm:h-9" disabled={disabled} aria-label={`Sem horário: ${label}`} onClick={onClick}>
      Sem horário
    </Button>
  );
}
