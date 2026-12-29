import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, Plus, TriangleAlert, Undo2, X } from "lucide-react";
import { BLACKLIST_IDENTIFIER_KINDS, BLACKLIST_LIMITS, type BlacklistEntryView, type BlacklistIdentifierKind } from "@albion-hub/shared";
import { createBlacklistEntry, editBlacklistEntry, BlacklistApiError, type BlacklistConflict, type BlacklistEditInput } from "@/api/blacklist";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  conflictMessage,
  counterState,
  draftFromEntry,
  identifierError,
  identifierLabel,
  publicTextChange,
  summarizeEdit,
  type BlacklistDraft,
} from "@/lib/blacklist";

/**
 * Cadastrar ou editar uma entrada da blacklist (TASK-114.02, BL7 e BL8). Dois campos de texto separados: o do
 * mural (outras pessoas veem) e a nota interna (só a staff). Editar passa por uma confirmação que mostra o que
 * muda, com o texto do mural de antes e de depois. Uma recusa mantém o que foi digitado: o diálogo não fecha
 * em erro, e o conflito de identificador leva até a entrada que já o tem, com o rascunho guardado pela tela.
 */

export type BlacklistDialogTarget = { mode: "create"; draft: BlacklistDraft } | { mode: "edit"; entry: BlacklistEntryView };

interface ErrorNote {
  text: string;
  id: number;
  conflicts: BlacklistConflict[];
}

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return sequence;
};

const KIND_OPTIONS = BLACKLIST_IDENTIFIER_KINDS;
const FOOTER = "flex-col sm:flex-row-reverse sm:justify-start";
/** Altura de botão do painel no desktop; no celular, alvo de 44px. */
const TARGET = "h-auto min-h-11 py-2 whitespace-normal text-center break-words sm:h-9 sm:min-h-0 sm:py-0";

export function BlacklistEntryDialog({
  target,
  returnFocusSelector,
  onClose,
  onSaved,
  onOpenExisting,
}: {
  target: BlacklistDialogTarget;
  /** Seletor do elemento que recebe o foco ao fechar (a linha da entrada ou o botão Adicionar). */
  returnFocusSelector: string;
  onClose: () => void;
  onSaved: (entry: BlacklistEntryView, mode: "created" | "edited") => void;
  /** Conflito: a tela guarda o rascunho e abre a entrada que já tem o identificador. */
  onOpenExisting: (entryId: string, draft: BlacklistDraft) => void;
}) {
  const entry = target.mode === "edit" ? target.entry : null;
  // Linha de base da edição: só os textos. O que a staff mudou é comparado contra ela.
  const [baseline] = useState<BlacklistDraft>(() => (entry ? draftFromEntry(entry) : { displayName: "", publicText: "", internalNote: "", identifiers: [] }));
  const [draft, setDraft] = useState<BlacklistDraft>(() => (target.mode === "create" ? target.draft : draftFromEntry(target.entry)));
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [kind, setKind] = useState<BlacklistIdentifierKind>("game_nick");
  const [value, setValue] = useState("");
  const [valueError, setValueError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNote | null>(null);
  const ids = { name: useId(), publicText: useId(), internalNote: useId(), value: useId(), nameHelp: useId(), valueHelp: useId() };

  const existing = entry ? entry.identifiers.filter((i) => i.active) : [];
  const keptCount = existing.filter((i) => !removedIds.includes(i.id)).length + draft.identifiers.length;
  const mural = counterState(draft.publicText.length, BLACKLIST_LIMITS.publicText);
  const note = counterState(draft.internalNote.length, BLACKLIST_LIMITS.internalNote);
  const removedLabels = existing.filter((i) => removedIds.includes(i.id)).map((i) => `${identifierLabel(i.kind)}: ${i.value}`);
  const changes = entry ? summarizeEdit(baseline, draft, removedLabels) : [];
  const muralChange = publicTextChange(baseline.publicText, draft.publicText);

  /** Campo de identificador novo: valida antes de entrar na lista, e Enter adiciona em vez de enviar o formulário. */
  function addIdentifier() {
    const err = identifierError(kind, value);
    if (err) {
      setValueError(err);
      return;
    }
    const clean = value.trim();
    const dup = draft.identifiers.some((i) => i.kind === kind && i.value.trim().toLowerCase() === clean.toLowerCase());
    if (dup) {
      setValueError("Esse identificador já está na lista deste formulário.");
      return;
    }
    setDraft((d) => ({ ...d, identifiers: [...d.identifiers, { kind, value: clean }] }));
    setValue("");
    setValueError(null);
    setFormError(null);
  }

  function onValueKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      addIdentifier();
    }
  }

  function toggleRemove(id: string) {
    setRemovedIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
    setFormError(null);
  }

  /** Passa do formulário para a revisão da edição, ou manda gravar a criação direto. */
  function submit() {
    if (busy) return;
    if (!draft.displayName.trim()) {
      setFormError("Informe o nome da pessoa.");
      return;
    }
    if (keptCount === 0) {
      setFormError("A entrada precisa de ao menos um identificador.");
      return;
    }
    setError(null);
    setFormError(null);
    if (entry) {
      if (changes.length === 0) {
        setFormError("Nada mudou nesta entrada.");
        return;
      }
      setReview(true);
      return;
    }
    void save();
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (target.mode === "create") {
        const { entry: created } = await createBlacklistEntry({
          displayName: draft.displayName.trim(),
          publicText: draft.publicText.trim() || null,
          internalNote: draft.internalNote.trim() || null,
          identifiers: draft.identifiers,
        });
        onSaved(created, "created");
        return;
      }
      const body: BlacklistEditInput = {};
      if (draft.displayName.trim() !== baseline.displayName.trim()) body.displayName = draft.displayName.trim();
      if (muralChange.kind !== "unchanged") body.publicText = muralChange.after;
      if (draft.internalNote.trim() !== baseline.internalNote.trim()) body.internalNote = draft.internalNote.trim() || null;
      if (draft.identifiers.length > 0) body.addIdentifiers = draft.identifiers;
      if (removedIds.length > 0) body.removeIdentifierIds = removedIds;
      const { entry: edited } = await editBlacklistEntry(target.entry.id, body);
      onSaved(edited, "edited");
    } catch (e) {
      // Recusa de regra (403, 409): nada foi gravado, então o formulário e a revisão continuam como estavam.
      if (e instanceof BlacklistApiError && e.status === 409 && e.conflicts.length > 0) {
        setError({ text: conflictMessage(e.conflicts), id: nextId(), conflicts: e.conflicts });
      } else {
        setError({ text: errorText(e, "Não foi possível gravar a entrada. Tente de novo."), id: nextId(), conflicts: [] });
      }
      setBusy(false);
      return;
    }
    setBusy(false);
  }

  const title = target.mode === "create" ? "Adicionar pessoa à blacklist" : `Editar ${baseline.displayName || "entrada"}`;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        onEscapeKeyDown={(e) => busy && e.preventDefault()}
        onPointerDownOutside={(e) => busy && e.preventDefault()}
        onInteractOutside={(e) => busy && e.preventDefault()}
        onOpenAutoFocus={(e) => {
          const target = document.querySelector<HTMLElement>('[role="dialog"] [data-initial-focus]');
          if (!target) return;
          e.preventDefault();
          target.focus();
        }}
        onCloseAutoFocus={(e) => {
          const el = document.querySelector<HTMLElement>(returnFocusSelector) ?? document.querySelector<HTMLElement>("[data-blacklist-add]");
          if (!el) return;
          e.preventDefault();
          el.focus();
        }}
      >
        {review && entry ? (
          <section aria-labelledby={`${ids.name}-review`} className="space-y-4">
            <DialogHeader className="text-left">
              <DialogTitle id={`${ids.name}-review`}>Confirmar alterações em {baseline.displayName}</DialogTitle>
              <DialogDescription>Confira o que muda antes de gravar. Nada é gravado até você confirmar.</DialogDescription>
            </DialogHeader>
            <ul className="divide-y rounded-lg border text-sm" aria-label="O que muda">
              {changes.map((line) => (
                <li key={line} className="px-3 py-2 break-words [overflow-wrap:anywhere]">
                  {line}
                </li>
              ))}
            </ul>
            {muralChange.kind !== "unchanged" && (
              <p className="text-xs text-muted-foreground">Outras pessoas veem o texto do mural quando ele estiver ligado. O mural ainda não está ligado nesta versão.</p>
            )}
            {removedIds.length > 0 && (
              <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0">Os identificadores tirados deixam de casar com a pessoa. Quem for tirado não some do histórico.</span>
              </p>
            )}
            {error && <ErrorBlock note={error} onOpen={(id) => onOpenExisting(id, draft)} />}
            <DialogFooter className={FOOTER}>
              <Button className={`press ${TARGET}`} disabled={busy} onClick={() => void save()} data-initial-focus>
                {busy && <Loader2 className="animate-spin" />}
                {busy ? "Gravando…" : "Confirmar e gravar"}
              </Button>
              <Button variant="ghost" className={TARGET} disabled={busy} onClick={() => setReview(false)}>
                Voltar ao formulário
              </Button>
            </DialogFooter>
          </section>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            className="space-y-5"
            noValidate
          >
            <DialogHeader className="text-left">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {target.mode === "create"
                  ? "Quem está aqui aparece na busca por qualquer um dos identificadores. A lista avisa a staff e não bloqueia ninguém."
                  : "Ajuste o nome, os textos e os identificadores. Ao gravar, você confere o que muda."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5">
              <Label htmlFor={ids.name}>Nome</Label>
              <Input
                id={ids.name}
                data-initial-focus
                value={draft.displayName}
                maxLength={BLACKLIST_LIMITS.displayName}
                disabled={busy}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, displayName: e.target.value }));
                  setFormError(null);
                }}
                aria-describedby={`${ids.nameHelp}${formError === "Informe o nome da pessoa." ? ` ${ids.name}-err` : ""}`}
                aria-invalid={formError === "Informe o nome da pessoa." || undefined}
              />
              <p id={ids.nameHelp} className="text-xs text-muted-foreground">
                Como aparece na lista. Pode ser o nick ou o nome que a staff usa.
              </p>
            </div>

            <fieldset className="space-y-2" disabled={busy}>
              <legend className="text-sm font-medium">Identificadores</legend>
              <p className="text-xs text-muted-foreground">Qualquer um deles faz a pessoa aparecer na busca. Um ID que já está em outra entrada não entra de novo.</p>
              <ul className="flex flex-wrap gap-2" aria-label="Identificadores da entrada">
                {existing.map((i) => {
                  const gone = removedIds.includes(i.id);
                  return (
                    <li key={i.id} className={`flex min-h-9 max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-sm ${gone ? "border-dashed text-muted-foreground" : "bg-muted/40"}`}>
                      <span className={`min-w-0 break-all ${gone ? "line-through" : ""}`}>
                        <span className="text-muted-foreground">{identifierLabel(i.kind)}: </span>
                        {i.value}
                      </span>
                      {gone && <span className="text-xs text-muted-foreground">sai ao gravar</span>}
                      <Button type="button" variant="ghost" size="sm" className={`press ${TARGET} px-2`} onClick={() => toggleRemove(i.id)} aria-label={gone ? `Desfazer tirada de ${i.value}` : `Tirar ${i.value}`}>
                        {gone ? <Undo2 /> : <X />}
                        {gone ? "Desfazer" : "Tirar"}
                      </Button>
                    </li>
                  );
                })}
                {draft.identifiers.map((i) => (
                  <li key={`${i.kind}-${i.value}`} className="flex min-h-9 max-w-full items-center gap-1.5 rounded-md border border-foreground/30 px-2 py-1 text-sm">
                    <span className="min-w-0 break-all">
                      <span className="text-muted-foreground">{identifierLabel(i.kind)}: </span>
                      {i.value}
                    </span>
                    <span className="text-xs text-muted-foreground">novo</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={`press ${TARGET} px-2`}
                      onClick={() => setDraft((d) => ({ ...d, identifiers: d.identifiers.filter((x) => x !== i) }))}
                      aria-label={`Remover ${i.value} do formulário`}
                    >
                      <X />
                      Remover
                    </Button>
                  </li>
                ))}
              </ul>

              <div className="grid gap-2 sm:grid-cols-[11rem_1fr_auto] sm:items-start">
                <div className="space-y-1">
                  <Label htmlFor={`${ids.value}-kind`} className="sr-only">
                    Tipo do identificador
                  </Label>
                  <select
                    id={`${ids.value}-kind`}
                    value={kind}
                    onChange={(e) => setKind(e.target.value as BlacklistIdentifierKind)}
                    className="h-11 w-full rounded-md border bg-background px-3 text-sm sm:h-9"
                  >
                    {KIND_OPTIONS.map((k) => (
                      <option key={k} value={k}>
                        {identifierLabel(k)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={ids.value} className="sr-only">
                    Valor do identificador
                  </Label>
                  <Input
                    id={ids.value}
                    value={value}
                    placeholder={kind === "discord_handle" ? "@ ou usuário" : "Valor"}
                    maxLength={BLACKLIST_LIMITS.identifierValue}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setValueError(null);
                    }}
                    onKeyDown={onValueKey}
                    aria-describedby={`${ids.valueHelp}${valueError ? ` ${ids.value}-err` : ""}`}
                    aria-invalid={valueError !== null || undefined}
                  />
                  <p id={ids.valueHelp} className="text-xs text-muted-foreground">
                    Enter inclui na lista.
                  </p>
                  {valueError && (
                    <p id={`${ids.value}-err`} role="alert" className="text-xs text-destructive">
                      {valueError}
                    </p>
                  )}
                </div>
                <Button type="button" variant="outline" className={`press ${TARGET}`} onClick={addIdentifier}>
                  <Plus />
                  Incluir
                </Button>
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={ids.publicText}>Texto do mural</Label>
              <Textarea
                id={ids.publicText}
                value={draft.publicText}
                maxLength={BLACKLIST_LIMITS.publicText}
                rows={3}
                disabled={busy}
                onChange={(e) => setDraft((d) => ({ ...d, publicText: e.target.value }))}
                aria-describedby={`${ids.publicText}-help`}
              />
              <p id={`${ids.publicText}-help`} className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
                <span>Outras pessoas veem este texto no mural do Discord quando ele estiver ligado. Ainda não está ligado: nada foi publicado.</span>
                <span className={`num shrink-0 ${mural.state === "over" ? "text-destructive" : ""}`}>{mural.text}</span>
              </p>
            </div>

            <div className="space-y-1.5 rounded-lg border border-dashed p-3">
              <Label htmlFor={ids.internalNote}>Nota interna</Label>
              <Textarea
                id={ids.internalNote}
                value={draft.internalNote}
                maxLength={BLACKLIST_LIMITS.internalNote}
                rows={3}
                disabled={busy}
                onChange={(e) => setDraft((d) => ({ ...d, internalNote: e.target.value }))}
                aria-describedby={`${ids.internalNote}-help`}
              />
              <p id={`${ids.internalNote}-help`} className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
                <span>Só a staff e os admins veem. Nunca vai ao mural nem à timeline.</span>
                <span className={`num shrink-0 ${note.state === "over" ? "text-destructive" : ""}`}>{note.text}</span>
              </p>
            </div>

            {formError && (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            )}
            {error && <ErrorBlock note={error} onOpen={(id) => onOpenExisting(id, draft)} />}

            <DialogFooter className={FOOTER}>
              <Button type="submit" className={`press ${TARGET}`} disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}
                {busy ? "Gravando…" : target.mode === "create" ? "Adicionar à blacklist" : "Revisar alterações"}
              </Button>
              <Button type="button" variant="ghost" className={TARGET} disabled={busy} onClick={onClose}>
                Cancelar
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Erro da gravação: recebe o foco ao aparecer (uma vez, por `id`). Conflito traz um botão por entrada que já tem o identificador. */
function ErrorBlock({ note, onOpen }: { note: ErrorNote; onOpen: (entryId: string) => void }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [note.id]);
  return (
    <div className="space-y-3">
      <p ref={ref} role="alert" tabIndex={-1} className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {note.text}
      </p>
      {note.conflicts.map((c) => (
        <Button key={`${c.kind}-${c.value}`} type="button" variant="outline" className={`press ${TARGET}`} onClick={() => onOpen(c.entry.id)}>
          Abrir a entrada de {c.entry.displayName}
        </Button>
      ))}
    </div>
  );
}
