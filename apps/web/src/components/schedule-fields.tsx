import type { RefObject } from "react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ScheduleDraft } from "@/lib/schedule";

/**
 * Campos de início e fechamento das inscrições, iguais na criação de evento, no "Mudar horário" e na reabertura
 * (TASK-094). Cada campo tem "Sem horário" ao lado. O valor é de Brasília (ver `lib/schedule.ts`).
 *
 * Data incompleta (apagar só o dia pelo teclado) não é vazio: o navegador devolve `""` com `validity.badInput`.
 * Por isso o estado "incompleto" vem do próprio elemento (`partial`), lido em `onInput`, que dispara mesmo
 * quando o valor continua `""`. Quem chama bloqueia o envio enquanto houver incompleto.
 */

/** Campo com data incompleta, lido do elemento (`validity.badInput`). */
export interface PartialFields {
  startsAt: boolean;
  signupsCloseAt: boolean;
}

export const NO_PARTIAL: PartialFields = { startsAt: false, signupsCloseAt: false };

export const PARTIAL_MESSAGE = "Complete a data e a hora, ou use Sem horário";

/**
 * Lê a data incompleta direto do elemento, no momento de decidir (envio, botão). Não depende de onChange: ir de
 * válido para incompleto mantém o valor `""`, e o evento pode não disparar.
 */
export function readPartial(startsEl: HTMLInputElement | null, closesEl: HTMLInputElement | null): PartialFields {
  return { startsAt: !!startsEl?.validity.badInput, signupsCloseAt: !!closesEl?.validity.badInput };
}

/** Foco no primeiro campo incompleto. */
export function focusPartial(flags: PartialFields, startsEl: HTMLInputElement | null, closesEl: HTMLInputElement | null) {
  (flags.startsAt ? startsEl : closesEl)?.focus();
}

export function ScheduleFields({
  value,
  partial,
  onChange,
  locked,
  closeError,
  startsRef,
  closesRef,
}: {
  value: ScheduleDraft;
  partial: PartialFields;
  onChange: (next: ScheduleDraft, partial: PartialFields) => void;
  /** Durante a gravação: campos ficam só de leitura (continuam com foco), sem editar nem regravar. */
  locked?: boolean;
  /** Frase de erro do fechamento (ordem entre os dois). Aparece sob o campo e é lida por leitor de tela. */
  closeError?: string | null;
  startsRef: RefObject<HTMLInputElement | null>;
  closesRef: RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const startsId = `${id}-starts`;
  const closesId = `${id}-closes`;
  const startsErr = `${id}-starts-error`;
  const closesErr = `${id}-closes-error`;
  const noteId = `${id}-note`;

  /** Lê o elemento e só avisa quando algo mudou: `onInput` e `onChange` chegam juntos e não podem duplicar. */
  function sync(field: keyof ScheduleDraft, el: HTMLInputElement) {
    const next = { ...value, [field]: el.value };
    const flags = { ...partial, [keyOfPartial(field)]: el.validity.badInput };
    if (next[field] !== value[field] || flags[keyOfPartial(field)] !== partial[keyOfPartial(field)]) onChange(next, flags);
  }

  /** "Sem horário": limpa também o texto parcial que o navegador ainda mostra (o valor React não basta). */
  function clear(field: keyof ScheduleDraft) {
    if (locked) return;
    const el = field === "startsAt" ? startsRef.current : closesRef.current;
    if (el) el.value = "";
    onChange({ ...value, [field]: "" }, { ...partial, [keyOfPartial(field)]: false });
  }

  const startsDescribed = [partial.startsAt ? startsErr : null, noteId].filter(Boolean).join(" ");
  const closesDescribed = [partial.signupsCloseAt ? closesErr : null, closeError ? `${closesId}-error` : null, noteId].filter(Boolean).join(" ");

  return (
    <div className="space-y-3">
      <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={startsId}>Início previsto</Label>
            <ClearButton label="Início previsto" disabled={value.startsAt === "" && !partial.startsAt} locked={locked} onClick={() => clear("startsAt")} />
          </div>
          <Input
            ref={startsRef}
            id={startsId}
            type="datetime-local"
            value={value.startsAt}
            readOnly={locked}
            aria-invalid={partial.startsAt || undefined}
            aria-describedby={startsDescribed}
            onChange={(e) => sync("startsAt", e.currentTarget)}
            onInput={(e) => sync("startsAt", e.currentTarget)}
            className="mt-1.5 h-11 sm:h-9"
          />
          {partial.startsAt && (
            <p id={startsErr} className="mt-1.5 text-sm font-medium text-destructive">
              {PARTIAL_MESSAGE}
            </p>
          )}
        </div>
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={closesId}>Fechamento das inscrições</Label>
            <ClearButton label="Fechamento das inscrições" disabled={value.signupsCloseAt === "" && !partial.signupsCloseAt} locked={locked} onClick={() => clear("signupsCloseAt")} />
          </div>
          <Input
            ref={closesRef}
            id={closesId}
            type="datetime-local"
            value={value.signupsCloseAt}
            readOnly={locked}
            aria-invalid={partial.signupsCloseAt || closeError ? true : undefined}
            aria-describedby={closesDescribed}
            onChange={(e) => sync("signupsCloseAt", e.currentTarget)}
            onInput={(e) => sync("signupsCloseAt", e.currentTarget)}
            className="mt-1.5 h-11 sm:h-9"
          />
          {partial.signupsCloseAt && (
            <p id={closesErr} className="mt-1.5 text-sm font-medium text-destructive">
              {PARTIAL_MESSAGE}
            </p>
          )}
          {closeError && (
            <p id={`${closesId}-error`} className="mt-1.5 text-sm font-medium text-destructive">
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

const keyOfPartial = (field: keyof ScheduleDraft): keyof PartialFields => field;

/** "Sem horário" ao lado de cada campo. Alvo de 44px no celular. `aria-disabled` (não `disabled`) para não perder o foco. */
function ClearButton({ label, disabled, locked, onClick }: { label: string; disabled: boolean; locked?: boolean; onClick: () => void }) {
  const off = disabled || locked;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-mr-2 h-11 px-2 aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:h-9"
      aria-disabled={off || undefined}
      aria-label={`Sem horário: ${label}`}
      onClick={() => {
        if (!off) onClick();
      }}
    >
      Sem horário
    </Button>
  );
}
