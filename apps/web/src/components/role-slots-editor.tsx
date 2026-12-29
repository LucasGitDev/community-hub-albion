import { EVENT_PARTY_SIZE_MAX, eventRoleSlotsSchema, roleSlotsIncreaseEffect, roleSlotsReductionError, type EventStatus } from "@albion-hub/shared";
import { Minus, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { RoleView } from "@/lib/events";
import { cn } from "@/lib/utils";

/**
 * Cabeçalho de uma role no roster da Central, com as vagas editáveis sob demanda (TASK-091).
 *
 * Fechado, a role mostra o nome, `confirmados/vagas` e o botão "Mudar vagas". Aberto, o botão vira
 * "Fechar" e o corpo mostra menos, campo, mais, Salvar e Cancelar. Enquanto a gravação está em curso
 * nada fecha (botão, Esc, Cancelar): se a API falhar, o erro aparece com o editor aberto. Erro devolve
 * o foco ao campo; sucesso fecha e devolve o foco ao botão. O rascunho mora aqui, e este componente
 * fica montado mesmo fechado, então a atualização periódica do roster não apaga o que está sendo
 * digitado. Nada grava a cada clique: cada gravação refaz o embed do Discord.
 */
export function RoleSlotsEditor({
  eventId,
  eventStatus,
  role,
  editable,
  onSaved,
  actions,
}: {
  eventId: string;
  eventStatus: EventStatus;
  role: RoleView;
  editable: boolean;
  onSaved: () => void;
  /** Menu da role (Renomear, Remover), ao lado de "Mudar vagas" (TASK-092). Só vem quando a role pode mudar. */
  actions?: ReactNode;
}) {
  const id = useId();
  const bodyId = `${id}-body`;
  const [open, setOpen] = useState(false);
  /** `null` = segue o servidor; texto = o que a pessoa digitou e ainda não salvou. */
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Erro ao salvar devolve o foco ao campo, mas só depois que ele deixa de estar desabilitado. */
  const refocusField = useRef(false);

  // Evento que deixou de aceitar mudança com o editor aberto: fecha e descarta o rascunho. Ajuste de
  // estado durante o render (padrão do React para prop que muda), sem efeito que dispara outro render.
  const [wasEditable, setWasEditable] = useState(editable);
  if (wasEditable !== editable) {
    setWasEditable(editable);
    if (!editable) {
      setOpen(false);
      setDraft(null);
      setSaveError(null);
    }
  }

  // Abrir leva o foco para o campo, para quem usa teclado não ter que procurá-lo.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Terminou a gravação com erro: o campo já está habilitado, então o foco volta a ele.
  useEffect(() => {
    if (!busy && refocusField.current) {
      refocusField.current = false;
      inputRef.current?.focus();
    }
  }, [busy]);

  const isOpen = open && editable;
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
  const atMin = valid && current <= 1;
  const atMax = valid && current >= EVENT_PARTY_SIZE_MAX;
  const minusDisabled = busy || !valid || current <= 1 || current <= role.confirmed;
  const plusDisabled = busy || atMax;
  // Limite de teto/piso aparece em texto, não só como botão apagado.
  const limitText = atMin ? "Mínimo de 1 vaga." : atMax ? `Máximo de ${EVENT_PARTY_SIZE_MAX} vagas.` : null;
  // A previsão do efeito fica aqui, antes de salvar. Depois de salvo, o aviso só diz o total.
  const effect = valid && added > 0 ? roleSlotsIncreaseEffect({ status: eventStatus, added, waiting: role.waitlist }) : null;
  const reductionText = belowConfirmed ? roleSlotsReductionError({ roleName: role.name, slots: current, confirmed: role.confirmed }) : null;
  const note = fieldError ?? reductionText ?? saveError;

  const count = (
    <span className={cn("num text-sm", role.full ? "text-muted-foreground" : "font-semibold")}>
      {role.confirmed}/{role.slots}
    </span>
  );

  // A descrição (TASK-039) fica sob o nome: é por ela que o caller julga se a pessoa certa está na role.
  const description = role.description && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{role.description}</p>;

  // Sem permissão ou em estado que não aceita mudança: só o cabeçalho, sem botão.
  if (!editable) {
    return (
      <>
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-medium">{role.name}</h3>
          {count}
        </div>
        {description}
      </>
    );
  }

  /** Recolhe e devolve o foco ao botão, que nunca sai da tela. Não checa `busy`: o sucesso usa isto. */
  function collapse() {
    setOpen(false);
    setDraft(null);
    setSaveError(null);
    toggleRef.current?.focus();
  }

  /** Fechar pelo usuário (botão, Esc, Cancelar). Durante a gravação não fecha, senão o erro se perde. */
  function dismiss() {
    if (busy) return;
    collapse();
  }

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
      // Só o total: a previsão de quem entra foi calculada antes e pode não valer mais se a lista mudou.
      toast.success(`${role.name}: ${current} ${current === 1 ? "vaga" : "vagas"}`);
      onSaved();
      collapse();
    } catch (e) {
      // O editor continua aberto com o número digitado, a frase da API aparece e o foco volta ao campo.
      refocusField.current = true;
      setSaveError(errorText(e, "Não foi possível salvar as vagas."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{role.name}</h3>
        <div className="flex items-center gap-2">
          {count}
          <Button
            ref={toggleRef}
            variant="ghost"
            size="sm"
            className="h-11 px-3 text-muted-foreground sm:h-9"
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            aria-label={isOpen ? `Fechar vagas de ${role.name}` : `Mudar vagas de ${role.name}`}
            onClick={() => (isOpen ? dismiss() : setOpen(true))}
          >
            {isOpen ? "Fechar" : "Mudar vagas"}
          </Button>
          {actions}
        </div>
      </div>
      {description}

      {isOpen && (
        <div
          id={bodyId}
          className="mt-2 rounded-lg border bg-muted/40 p-2.5"
          onKeyDown={(e) => {
            // Esc vale com o foco em qualquer ponto do editor, não só no campo.
            if (e.key === "Escape") dismiss();
          }}
        >
          <div className="flex items-end gap-2">
            <Button
              variant="outline"
              size="icon"
              className="size-11 sm:size-9"
              aria-label={`Tirar uma vaga de ${role.name}`}
              aria-describedby={`${id}-note`}
              disabled={minusDisabled}
              onClick={() => step(-1)}
            >
              <Minus />
            </Button>
            <div className="flex flex-col gap-1">
              <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
                Vagas
              </label>
              <Input
                ref={inputRef}
                id={id}
                inputMode="numeric"
                value={shown}
                disabled={busy}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void save();
                }}
                aria-invalid={!valid || belowConfirmed}
                aria-describedby={`${id}-note`}
                aria-label={`Vagas de ${role.name}`}
                className="num h-11 w-20 text-center sm:h-9"
              />
            </div>
            <Button
              variant="outline"
              size="icon"
              className="size-11 sm:size-9"
              aria-label={`Acrescentar uma vaga em ${role.name}`}
              aria-describedby={`${id}-note`}
              disabled={plusDisabled}
              onClick={() => step(1)}
            >
              <Plus />
            </Button>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button variant="secondary" size="sm" className="h-11 flex-1 sm:h-9 sm:flex-none" disabled={busy || !dirty || belowConfirmed} onClick={() => void save()}>
              {busy ? "Salvando…" : "Salvar vagas"}
            </Button>
            <Button variant="ghost" size="sm" className="h-11 flex-1 sm:h-9 sm:flex-none" disabled={busy} onClick={dismiss}>
              Cancelar
            </Button>
          </div>
          <p id={`${id}-note`} aria-live="polite" className="mt-2 space-y-1 text-xs leading-snug">
            {minusBlockedByConfirmed && !reductionText && <span className="block text-muted-foreground">Para tirar mais vagas, tire um confirmado antes.</span>}
            {limitText && !note && <span className="block text-muted-foreground">{limitText}</span>}
            {note && <span className="block font-medium text-destructive">{note}</span>}
            {effect && !note && <span className="block text-foreground">{effect}</span>}
          </p>
        </div>
      )}
    </>
  );
}
