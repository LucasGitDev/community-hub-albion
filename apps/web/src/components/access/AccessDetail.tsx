import { accessSummary } from "@albion-hub/shared";
import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { api, errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import {
  applySet,
  capabilityGroups,
  clearAll,
  diffSets,
  helpOf,
  labelOf,
  listLabels,
  needsDivider,
  personName,
  setOf,
  turnOff,
  turnOn,
  type AccessPerson,
} from "@/lib/access";
import { cn } from "@/lib/utils";
import { AccessConfirm } from "./AccessConfirm";

interface AccessDetailProps {
  person: AccessPerson;
  /** Quantos admins existem na comunidade: o último não pode ser tirado (a API recusa, a tela diz por quê). */
  adminCount: number;
  isMe: boolean;
  /** A tela da pessoa avisa a saída: sair com mudança pendente pede confirmação. */
  onDirtyChange: (dirty: boolean) => void;
  /** Depois de salvar ou mudar admin: a lista recarrega e a tela desta pessoa volta do servidor. */
  onChanged: () => void;
  /** Ligado pela página depois de uma gravação: a tela remonta, e o foco volta para o nome da pessoa em vez de se perder. */
  refocusRef: RefObject<boolean>;
}

const sentence = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Detalhe de uma pessoa (TASK-052.03): caixas por área, conjuntos prontos, barra de salvar e o papel de admin.
 * O rascunho vive aqui: a página remonta esta tela quando o servidor muda a pessoa, então nada fica velho.
 */
export function AccessDetail({ person, adminCount, isMe, onDirtyChange, onChanged, refocusRef }: AccessDetailProps) {
  const name = personName(person);
  const isAdmin = person.roles.includes("admin");
  const uid = useId();
  const [saved, setSaved] = useState<string[]>(person.capabilities);
  const [draft, setDraft] = useState<Set<string>>(() => new Set(person.capabilities));
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [adminAsk, setAdminAsk] = useState<"grant" | "revoke" | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [selfConfirmed, setSelfConfirmed] = useState(false);

  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!refocusRef.current) return;
    refocusRef.current = false;
    titleRef.current?.focus();
  }, [refocusRef]);

  const { enter, leave } = diffSets(saved, draft);
  const dirty = enter.length + leave.length > 0;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const summary = accessSummary({ roles: person.roles, capabilities: saved });
  const lastAdmin = isAdmin && adminCount <= 1;
  const groups = capabilityGroups();
  const dividerNeeded = needsDivider(draft);

  function toggle(capability: string, on: boolean) {
    setNotice(null);
    if (on) {
      const { next, added } = turnOn(draft, capability);
      setDraft(next);
      if (added.length > 0) setNotice(`Marcou também ${listLabels(added)}, exigido por ${labelOf(capability)}.`);
      return;
    }
    const { next, removed } = turnOff(draft, capability);
    setDraft(next);
    if (removed.length > 0) setNotice(`Desmarcou também ${listLabels(removed)}, que dependia de ${labelOf(capability)}.`);
  }

  function applyPreset(role: "caller" | "staff") {
    setDraft(applySet(draft, setOf(role)));
    setSaveError(null);
    setNotice(`Caixas do conjunto ${role === "caller" ? "Caller" : "Staff"} marcadas. Nada foi salvo ainda.`);
  }

  function clearDraft() {
    setDraft(clearAll());
    setSaveError(null);
    setNotice("Todas as caixas desmarcadas. Nada foi salvo ainda.");
  }

  function discard() {
    setDraft(new Set(saved));
    setSaveError(null);
    setNotice(null);
    // A barra some junto com o botão que tinha o foco.
    titleRef.current?.focus();
  }

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api<{ capabilities: string[] }>(`/api/admin/users/${person.id}/capabilities`, {
        method: "PUT",
        body: JSON.stringify({ capabilities: [...draft].sort() }),
      });
      setSaved(res.capabilities);
      setDraft(new Set(res.capabilities));
      setNotice(null);
      toast.success(`Permissões de ${name} salvas: ${sentence(enter.length, "entrou", "entraram")}, ${sentence(leave.length, "saiu", "saíram")}.`);
      onChanged();
    } catch (e) {
      // A marca fica como estava: o que a pessoa escolheu não se perde por causa da API.
      setSaveError(errorText(e, "Não foi possível salvar. Suas marcas continuam aqui; tente de novo."));
    } finally {
      setSaving(false);
    }
  }

  async function changeAdmin(grant: boolean) {
    setAdminBusy(true);
    setAdminError(null);
    try {
      await api(`/api/admin/users/${person.id}/roles/admin`, { method: grant ? "PUT" : "DELETE" });
      setAdminAsk(null);
      setSelfConfirmed(false);
      toast.success(grant ? `${name} agora é admin.` : `${name} deixou de ser admin.`);
      onChanged();
    } catch (e) {
      setAdminAsk(null);
      setAdminError(errorText(e, "Não foi possível alterar o papel de admin."));
    } finally {
      setAdminBusy(false);
    }
  }

  const sectionId = `${uid}-detail`;

  return (
    <section aria-labelledby={sectionId} className="min-w-0 overflow-clip rounded-xl border bg-card text-card-foreground">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 id={sectionId} ref={titleRef} tabIndex={-1} className="truncate text-lg font-semibold outline-none">
            {name}
          </h2>
          <p className="truncate text-sm text-muted-foreground">
            @{person.discordUsername} · {summary.label}
          </p>
        </div>
      </header>

      {isAdmin ? (
        <div className="space-y-3 p-4">
          <p className="text-sm">
            <span className="font-medium">Acesso total.</span> Admin passa por todas as regras, não tem caixas para marcar e é o único que concede ou tira permissões.
          </p>
          {lastAdmin && <p id={`${uid}-last-admin`} className="text-sm text-muted-foreground">É o último admin. A comunidade precisa de pelo menos um: dê o papel a outra pessoa antes de tirar o dela.</p>}
          {adminError && (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
              {adminError}
            </p>
          )}
          {/* aria-disabled, não disabled: segue focável e o motivo chega ao teclado. O onClick barra de novo. */}
          <Button
            variant="destructive"
            disabled={adminBusy}
            aria-disabled={lastAdmin || undefined}
            aria-describedby={lastAdmin ? `${uid}-last-admin` : undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (!lastAdmin) setAdminAsk("revoke");
            }}
          >
            Tirar admin
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => applyPreset("caller")} disabled={saving} aria-describedby={`${uid}-presets`}>
              Aplicar Caller
            </Button>
            <Button variant="outline" size="sm" onClick={() => applyPreset("staff")} disabled={saving} aria-describedby={`${uid}-presets`}>
              Aplicar Staff
            </Button>
            <Button variant="ghost" size="sm" onClick={clearDraft} disabled={saving || draft.size === 0}>
              Limpar
            </Button>
            <p id={`${uid}-presets`} className="w-full text-xs text-muted-foreground">
              Os conjuntos somam às caixas já marcadas e não salvam nada. Ajuste à vontade e depois salve.
            </p>
          </div>

          <div className="pb-2">
            {groups.map((group) => (
              <fieldset key={group.area} className="min-w-0 border-b last:border-b-0">
                <legend className="px-4 pt-4 pb-1 text-xs font-medium text-muted-foreground">{group.title}</legend>
                <ul className="divide-y">
                  {group.items.map((c) => {
                    const id = `${uid}-${c.name.replace(/[^a-zA-Z]/g, "-")}`;
                    const on = draft.has(c.name);
                    const requires = c.requires ?? [];
                    const describedBy = [`${id}-help`, requires.length ? `${id}-requires` : null, c.name === "splits:paid-in-game" && on && dividerNeeded ? `${id}-divider` : null]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <li key={c.name} className="px-4">
                        <label className={cn("flex min-h-11 cursor-pointer items-start gap-3 py-3", saving && "cursor-progress opacity-70")}>
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed"
                            checked={on}
                            disabled={saving}
                            onChange={(e) => toggle(c.name, e.target.checked)}
                            aria-describedby={describedBy}
                          />
                          <span className="min-w-0">
                            <span className="block text-sm font-medium">{c.label}</span>
                            <span id={`${id}-help`} className="block text-sm text-muted-foreground">
                              {helpOf(c.name)}
                            </span>
                            {requires.length > 0 && (
                              <span id={`${id}-requires`} className="block text-xs text-muted-foreground">
                                Precisa de {listLabels(requires)}, que é marcada junto.
                              </span>
                            )}
                            {c.name === "splits:paid-in-game" && on && dividerNeeded && (
                              <span id={`${id}-divider`} className="mt-1 flex items-start gap-2 text-sm">
                                <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                                Sozinha não serve: sem quem divide não há split onde marcar. Marque também Conduzir os próprios eventos, Gerir qualquer evento ou Dividir e estornar qualquer split.
                              </span>
                            )}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            ))}
          </div>

          <div className="space-y-2 border-t px-4 py-4">
            <p className="text-sm font-medium">Papel de admin</p>
            <p className="text-sm text-muted-foreground">Admin tem acesso total e concede ou tira permissões de qualquer pessoa. Dê só a quem vai administrar o painel.</p>
            {adminError && (
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
                {adminError}
              </p>
            )}
            <Button
              variant="outline"
              disabled={adminBusy}
              aria-disabled={dirty || undefined}
              aria-describedby={dirty ? `${uid}-admin-dirty` : undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => {
                if (!dirty) setAdminAsk("grant");
              }}
            >
              Tornar admin
            </Button>
            {dirty && <p id={`${uid}-admin-dirty`} className="text-xs text-muted-foreground">Salve ou descarte as caixas antes de mudar o papel de admin.</p>}
          </div>

          {/* Sempre montado: o leitor de tela só anuncia o que muda dentro de uma região que já existia. */}
          <p role="status" className="sr-only">
            {notice}
          </p>
          {dirty && (
            <div
              role="region"
              aria-label="Mudanças pendentes"
              className="sticky bottom-0 z-10 flex items-center justify-between gap-4 border-t bg-card px-4 py-3"
            >
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium" aria-live="polite">
                  {sentence(enter.length, "permissão entra", "permissões entram")}, {sentence(leave.length, "sai", "saem")}
                </p>
                {leave.length > 0 && (
                  <p className="text-sm">
                    <span className="font-medium text-destructive">Sai:</span> {listLabels(leave)}
                  </p>
                )}
                {notice && (
                  <p aria-hidden className="flex items-start gap-2 text-sm text-muted-foreground">
                    <Info className="mt-0.5 size-4 shrink-0" />
                    {notice}
                  </p>
                )}
                {saveError && (
                  <p role="alert" className="text-sm text-destructive">
                    {saveError}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="ghost" onClick={discard} disabled={saving}>
                  Descartar
                </Button>
                <Button onClick={() => void save()} disabled={saving}>
                  {saving ? "Salvando…" : "Salvar"}
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <AccessConfirm
        open={adminAsk === "grant"}
        title={`Tornar ${name} admin?`}
        description="Admin tem acesso total e concede ou tira permissões de qualquer pessoa, inclusive de outro admin."
        confirmLabel="Tornar admin"
        onConfirm={() => void changeAdmin(true)}
        onCancel={() => setAdminAsk(null)}
      />
      <AccessConfirm
        open={adminAsk === "revoke"}
        title={isMe ? "Tirar o seu próprio admin?" : `Tirar admin de ${name}?`}
        description={
          isMe
            ? "Você perde o acesso total agora. Só outro admin pode devolver."
            : "A pessoa perde o acesso total. As permissões que ela tiver continuam como estão."
        }
        confirmLabel={isMe ? "Tirar meu admin" : "Tirar admin"}
        destructive
        confirmDisabled={isMe && !selfConfirmed}
        extra={
          isMe ? (
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={selfConfirmed} onChange={(e) => setSelfConfirmed(e.target.checked)} />
              Entendo que perco o acesso de admin agora.
            </label>
          ) : undefined
        }
        onConfirm={() => void changeAdmin(false)}
        onCancel={() => {
          setAdminAsk(null);
          setSelfConfirmed(false);
        }}
      />
    </section>
  );
}
