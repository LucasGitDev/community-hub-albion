import { EVENT_PARTY_SIZE_MAX, eventRoleSlotsSchema, roleSlotsIncreaseEffect, roleSlotsReductionError, type EventStatus } from "@albion-hub/shared";
import { Minus, Plus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RoleView } from "@/lib/events";

/**
 * Vagas de uma role no roster da Central (TASK-091). Quem pode mudar vê menos, mais, o número e
 * Salvar; quem não pode vê só o número. O rascunho mora aqui e não no pai: a atualização periódica do
 * roster não apaga o que está sendo digitado. Nada grava a cada clique (cada gravação refaz o embed).
 */
export function RoleSlotsEditor({
  eventId,
  eventStatus,
  role,
  editable,
  onSaved,
}: {
  eventId: string;
  eventStatus: EventStatus;
  role: RoleView;
  editable: boolean;
  onSaved: () => void;
}) {
  const id = useId();
  /** `null` = segue o servidor; texto = o que a pessoa digitou ou ajustou e ainda não salvou. */
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const shown = draft ?? String(role.slots);
  // Só dígitos contam: `Number("1e2")` e `Number("0x10")` não podem virar vaga por acidente.
  const typed = shown.trim();
  const current = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
  const parsed = eventRoleSlotsSchema.safeParse({ slots: current });
  const valid = parsed.success;
  const fieldError = valid ? null : typed === "" ? `Digite um número de 1 a ${EVENT_PARTY_SIZE_MAX}.` : Number.isNaN(current) ? "Digite só números inteiros." : (parsed.error?.issues[0]?.message ?? null);
  const added = current - role.slots;
  const dirty = valid && current !== role.slots;
  const belowConfirmed = valid && current < role.confirmed;
  const minusBlockedByConfirmed = valid && current > 1 && current <= role.confirmed;
  const minusDisabled = busy || !valid || current <= 1 || current <= role.confirmed;
  const plusDisabled = busy || (valid && current >= EVENT_PARTY_SIZE_MAX);
  const effect = valid && added > 0 ? roleSlotsIncreaseEffect({ status: eventStatus, added, waiting: role.waitlist }) : null;

  const reductionText = belowConfirmed ? roleSlotsReductionError({ roleName: role.name, slots: current, confirmed: role.confirmed }) : null;
  const note = fieldError ?? reductionText ?? saveError;

  /** Digitar só guarda o rascunho. Vazio ou fora da regra aparece como erro de campo, nunca grava. */
  function type(raw: string) {
    setSaveError(null);
    setDraft(raw);
  }

  /** Ajuste com botão parte do número que está na tela (o digitado, se houver). */
  function step(by: number) {
    setSaveError(null);
    setDraft(String(Math.max(1, (valid ? current : role.slots) + by)));
  }

  async function save() {
    if (!dirty || belowConfirmed || busy) return;
    setBusy(true);
    setSaveError(null);
    try {
      await api.setEventRoleSlots(eventId, role.slotId, current);
      toast.success(`${role.name}: ${current} ${current === 1 ? "vaga" : "vagas"}`, { description: effect ?? undefined });
      setDraft(null);
      onSaved();
    } catch (e) {
      // O rascunho fica: quem digitou não perde o número, e a frase da API aparece no lugar.
      setSaveError(errorText(e, "Não foi possível salvar as vagas."));
    } finally {
      setBusy(false);
    }
  }

  // Sem permissão ou em estado que não aceita mudança, o cabeçalho da role mostra só o número (leitura).
  if (!editable) return null;

  return (
    <div className="mt-2 rounded-lg border bg-muted/40 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id} className="text-xs text-muted-foreground">
          Vagas
        </Label>
        <Button
          variant="outline"
          size="icon"
          className="size-11 sm:size-9"
          aria-label={`Tirar uma vaga de ${role.name}`}
          disabled={minusDisabled}
          aria-describedby={`${id}-note`}
          onClick={() => step(-1)}
        >
          <Minus />
        </Button>
        <Input
          id={id}
          inputMode="numeric"
          value={shown}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            if (e.key === "Escape") setDraft(null);
          }}
          aria-invalid={!valid || belowConfirmed}
          aria-describedby={`${id}-note`}
          aria-label={`Vagas de ${role.name}`}
          disabled={busy}
          className="num h-11 w-20 text-center sm:h-9"
        />
        <Button variant="outline" size="icon" className="size-11 sm:size-9" aria-label={`Acrescentar uma vaga em ${role.name}`} disabled={plusDisabled} onClick={() => step(1)}>
          <Plus />
        </Button>
        <Button variant="secondary" size="sm" className="h-11 w-full sm:h-9 sm:w-auto" disabled={busy || !dirty || belowConfirmed} onClick={() => void save()}>
          {busy ? "Salvando…" : "Salvar vagas"}
        </Button>
        <span className="num text-xs text-muted-foreground">
          {role.confirmed} confirmado{role.confirmed === 1 ? "" : "s"}
        </span>
      </div>

      <p id={`${id}-note`} aria-live="polite" className="mt-2 space-y-1 text-xs leading-snug">
        {minusBlockedByConfirmed && !reductionText && (
          <span className="block text-muted-foreground">Para tirar mais vagas, tire um confirmado antes.</span>
        )}
        {note && <span className="block font-medium text-destructive">{note}</span>}
        {effect && !note && <span className="block text-foreground">{effect}</span>}
      </p>
    </div>
  );
}
