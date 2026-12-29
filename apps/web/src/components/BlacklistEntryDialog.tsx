import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, Plus, Undo2, X } from "lucide-react";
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
  identifierLabel,
  publicTextChange,
  summarizeEdit,
  withPendingIdentifier,
  type BlacklistDraft,
} from "@/lib/blacklist";

/**
 * Cadastrar ou editar uma entrada da blacklist (TASK-114.02, BL7 e BL8). Dois campos de texto separados: o do
 * mural (outras pessoas veem) e a nota interna (só a staff). Editar passa por uma revisão com antes e depois.
 *
 * Gravar sempre parte do PRÓXIMO rascunho: o valor digitado no campo de identificador e ainda não incluído entra
 * antes da validação, da revisão e da gravação, ou recusa com erro no próprio campo. Uma recusa mantém o que foi
 * digitado. Conflito leva até a entrada que já tem o identificador, levando junto o modo, a entrada e as saídas
 * marcadas, para a tela poder retomar exatamente este trabalho.
 */

/** Trabalho que a tela guarda quando um conflito tira a pessoa deste diálogo. */
export interface BlacklistPending {
  draft: BlacklistDraft;
  removedIds: string[];
}

export type BlacklistDialogTarget =
  | { mode: "create"; draft: BlacklistDraft }
  | { mode: "edit"; entry: BlacklistEntryView; draft?: BlacklistDraft; removedIds?: string[] };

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
  /** Conflito: a tela guarda o trabalho deste diálogo e abre a entrada que já tem o identificador. */
  onOpenExisting: (entryId: string, pending: BlacklistPending) => void;
}) {
  const entry = target.mode === "edit" ? target.entry : null;
  // Linha de base da edição: só os textos da entrada como estava. O que a staff mudou é comparado contra ela.
  const [baseline] = useState<BlacklistDraft>(() => (entry ? draftFromEntry(entry) : { displayName: "", publicText: "", internalNote: "", identifiers: [] }));
  const [draft, setDraft] = useState<BlacklistDraft>(() => (target.mode === "create" ? target.draft : (target.draft ?? draftFromEntry(target.entry))));
  const [removedIds, setRemovedIds] = useState<string[]>(() => (target.mode === "edit" ? (target.removedIds ?? []) : []));
  const [kind, setKind] = useState<BlacklistIdentifierKind>("game_nick");
  const [value, setValue] = useState("");
  const [valueError, setValueError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNote | null>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = { name: useId(), publicText: useId(), internalNote: useId(), value: useId(), nameHelp: useId(), valueHelp: useId() };

  const existing = entry ? entry.identifiers.filter((i) => i.active) : [];
  const mural = counterState(draft.publicText.length, BLACKLIST_LIMITS.publicText);
  const note = counterState(draft.internalNote.length, BLACKLIST_LIMITS.internalNote);

  /** Foca o campo que falhou, ao lado do erro. */
  useEffect(() => {
    if (valueError) valueRef.current?.focus();
  }, [valueError]);
  useEffect(() => {
    if (nameError) nameRef.current?.focus();
  }, [nameError]);

  function toggleRemove(id: string) {
    setRemovedIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
    setFormError(null);
  }

  /** Inclui o valor do campo de identificador no próximo rascunho. Recusa com erro no campo, sem mudar nada. */
  function takePendingIdentifier(): BlacklistDraft | null {
    const res = withPendingIdentifier(draft, kind, value);
    if (!res.ok) {
      setValueError(res.error);
      return null;
    }
    setValueError(null);
    setValue("");
    setDraft(res.draft);
    return res.draft;
  }

  function addIdentifier() {
    const next = takePendingIdentifier();
    if (next) setFormError(null);
  }

  function onValueKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      addIdentifier();
    }
  }

  /** Passa do formulário para a revisão (edição) ou grava a criação. Tudo parte do rascunho que já inclui o campo pendente. */
  function submit() {
    if (busy) return;
    const next = value.trim() === "" ? draft : takePendingIdentifier();
    if (!next) return;
    if (!next.displayName.trim()) {
      setNameError("Informe o nome da pessoa.");
      return;
    }
    setNameError(null);
    const kept = existing.filter((i) => !removedIds.includes(i.id)).length + next.identifiers.length;
    if (kept === 0) {
      setFormError("A entrada precisa de ao menos um identificador.");
      return;
    }
    setError(null);
    setFormError(null);
    if (entry) {
      if (changesOf(next).length === 0) {
        setFormError("Nada mudou nesta entrada.");
        return;
      }
      setReview(true);
      return;
    }
    void save(next);
  }

  function changesOf(d: BlacklistDraft): string[] {
    const labels = existing.filter((i) => removedIds.includes(i.id)).map((i) => `${identifierLabel(i.kind)}: ${i.value}`);
    return summarizeEdit(baseline, d, labels);
  }

  async function save(d: BlacklistDraft) {
    setBusy(true);
    setError(null);
    try {
      if (target.mode === "create") {
        const { entry: created } = await createBlacklistEntry({
          displayName: d.displayName.trim(),
          publicText: d.publicText.trim() || null,
          internalNote: d.internalNote.trim() || null,
          identifiers: d.identifiers,
        });
        onSaved(created, "created");
        return;
      }
      const body: BlacklistEditInput = {};
      if (d.displayName.trim() !== baseline.displayName.trim()) body.displayName = d.displayName.trim();
      const mural = publicTextChange(baseline.publicText, d.publicText);
      if (mural.kind !== "unchanged") body.publicText = mural.after;
      if (d.internalNote.trim() !== baseline.internalNote.trim()) body.internalNote = d.internalNote.trim() || null;
      if (d.identifiers.length > 0) body.addIdentifiers = d.identifiers;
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
    }
  }

  const title = target.mode === "create" ? "Adicionar pessoa à blacklist" : `Editar ${baseline.displayName || "entrada"}`;
  const muralChange = publicTextChange(baseline.publicText, draft.publicText);
  const addedIds = draft.identifiers;
  const removedItems = existing.filter((i) => removedIds.includes(i.id));

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-2xl"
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
          <section aria-labelledby={`${ids.name}-review`} className="min-w-0 space-y-4">
            <DialogHeader className="text-left">
              <DialogTitle id={`${ids.name}-review`} className="px-0 pr-8">Confirmar alterações</DialogTitle>
              <DialogDescription>Em {baseline.displayName}: confira o que muda antes de gravar. Nada é gravado até você confirmar.</DialogDescription>
            </DialogHeader>

            <div className="min-w-0 space-y-3 text-sm">
              {draft.displayName.trim() !== baseline.displayName.trim() && <Antes label="Nome" before={baseline.displayName} after={draft.displayName.trim()} />}
              {muralChange.kind !== "unchanged" && (
                <>
                  <Antes label="Texto do mural" before={muralChange.before ?? "Nenhum"} after={muralChange.after ?? "Nenhum"} />
                  <p className="text-xs text-muted-foreground">Outras pessoas veem o texto do mural quando ele estiver ligado. O mural ainda não está ligado nesta versão.</p>
                </>
              )}
              {draft.internalNote.trim() !== baseline.internalNote.trim() && (
                <p className="rounded-lg border p-3">
                  <span className="font-medium">Nota interna:</span> alterada
                </p>
              )}
              {addedIds.length > 0 && (
                <div className="space-y-1.5 rounded-lg border p-3">
                  <p className="font-medium">Identificadores que entram</p>
                  <ul className="space-y-1">
                    {addedIds.map((i) => (
                      <li key={`${i.kind}-${i.value}`} className="break-all">
                        {identifierLabel(i.kind)}: {i.value}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {removedItems.length > 0 && (
                <div className="space-y-1.5 rounded-lg border p-3">
                  <p className="font-medium">Identificadores que saem</p>
                  <ul className="space-y-1">
                    {removedItems.map((i) => (
                      <li key={i.id} className="break-all">
                        {identifierLabel(i.kind)}: {i.value}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted-foreground">Quem sair deixa de casar com a pessoa. O histórico fica.</p>
                </div>
              )}
            </div>

            {error && <ErrorBlock note={error} onOpen={(id) => onOpenExisting(id, { draft, removedIds })} />}
            <DialogFooter className={FOOTER}>
              <Button className={`press ${TARGET}`} disabled={busy} onClick={() => void save(draft)} data-initial-focus>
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
            className="min-w-0 space-y-5"
            noValidate
          >
            <DialogHeader className="pr-8 text-left">
              <DialogTitle className="px-0 pr-8 [overflow-wrap:anywhere]">{title}</DialogTitle>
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
                ref={nameRef}
                data-initial-focus
                value={draft.displayName}
                maxLength={BLACKLIST_LIMITS.displayName}
                disabled={busy}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, displayName: e.target.value }));
                  setNameError(null);
                }}
                aria-describedby={nameError ? `${ids.nameHelp} ${ids.name}-err` : ids.nameHelp}
                aria-invalid={nameError !== null || undefined}
              />
              <p id={ids.nameHelp} className="text-xs text-muted-foreground">
                Como aparece na lista. Pode ser o nick ou o nome que a staff usa.
              </p>
              {nameError && (
                <p id={`${ids.name}-err`} role="alert" className="text-xs text-destructive">
                  {nameError}
                </p>
              )}
            </div>

            <fieldset className="min-w-0 space-y-2" disabled={busy}>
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

              <div className="grid min-w-0 gap-2 sm:grid-cols-[11rem_1fr_auto] sm:items-start">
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
                    {BLACKLIST_IDENTIFIER_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {identifierLabel(k)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1">
                  <Label htmlFor={ids.value} className="sr-only">
                    Valor do identificador
                  </Label>
                  <Input
                    id={ids.value}
                    ref={valueRef}
                    value={value}
                    placeholder={kind === "discord_handle" ? "@ ou usuário" : "Valor"}
                    maxLength={BLACKLIST_LIMITS.identifierValue}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setValueError(null);
                    }}
                    onKeyDown={onValueKey}
                    aria-describedby={valueError ? `${ids.valueHelp} ${ids.value}-err` : ids.valueHelp}
                    aria-invalid={valueError !== null || undefined}
                  />
                  <p id={ids.valueHelp} className="text-xs text-muted-foreground">
                    Enter inclui na lista. Ao gravar, o valor digitado também entra.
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
              <Label htmlFor={ids.publicText}>Texto do mural (opcional)</Label>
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
              <Label htmlFor={ids.internalNote}>Nota interna (opcional)</Label>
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
            {error && <ErrorBlock note={error} onOpen={(id) => onOpenExisting(id, { draft, removedIds })} />}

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

/** Antes e depois de um campo, lado a lado no desktop e empilhados no celular. */
function Antes({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <div className="min-w-0 rounded-lg border p-3">
      <p className="mb-2 font-medium">{label}</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">Antes</p>
          <p className="break-words [overflow-wrap:anywhere]">{before}</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">Depois</p>
          <p className="break-words [overflow-wrap:anywhere]">{after}</p>
        </div>
      </div>
    </div>
  );
}

/** Erro da gravação: recebe o foco ao aparecer (uma vez, por `id`). Conflito traz um botão por entrada que já tem o identificador. */
function ErrorBlock({ note, onOpen }: { note: ErrorNote; onOpen: (entryId: string) => void }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [note.id]);
  return (
    <div className="min-w-0 space-y-3">
      <p ref={ref} role="alert" tabIndex={-1} className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm break-words outline-none focus-visible:ring-2 focus-visible:ring-ring">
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
