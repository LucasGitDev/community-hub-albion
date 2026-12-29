import { BUFFUNFA_ROLE_MAX, EVENT_PARTY_SIZE_MAX, EVENT_ROLE_NAME_MAX, eventRoleAddSchema, eventRoleRenameSchema, type EventRoleDto } from "@albion-hub/shared";
import { Loader2, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RoleView } from "@/lib/events";
import { fetchEventRoles } from "@/templates/api";

/**
 * Edição das roles de um evento já criado (TASK-092, ME6): adicionar, renomear e tirar. Tudo mora na
 * Central, com a mesma permissão de "Mudar vagas": quem chega aqui já passou pelo `canEditRoleSlots`.
 *
 * Erro da API aparece dentro do diálogo, com ele aberto, e o foco fica no campo. Enquanto grava, nada
 * fecha e os botões ficam desabilitados. Sucesso fecha e avisa com toast; o roster é recarregado pelo
 * `onChanged`. Alvos de toque têm 44px no celular (`h-11`), igual ao resto da linha.
 */

const ITEM = "min-h-11 gap-2 sm:min-h-0";

/** Menu "…" ao lado de "Mudar vagas": Renomear e Remover. Só aparece quando a role pode mudar. */
export function RoleActionsMenu({ role, onRename, onRemove }: { role: RoleView; onRename: () => void; onRemove: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-11 text-muted-foreground sm:size-9" aria-label={`Ações da role ${role.name}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-44">
        <DropdownMenuItem className={ITEM} onSelect={onRename}>
          <Pencil />
          Renomear
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" className={ITEM} onSelect={onRemove}>
          <Trash2 />
          Remover
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Botão abaixo da última role. Sem roles, ainda assim aparece: é a forma de montar o evento na mão. */
export function AddRoleButton({ onClick }: { onClick: () => void }) {
  return (
    <div className="px-4 py-3">
      <Button variant="outline" size="sm" className="h-11 w-full sm:h-9 sm:w-auto" onClick={onClick}>
        <Plus />
        Adicionar role
      </Button>
    </div>
  );
}

/** Erro que sai da API, dentro do diálogo. `role="alert"` para o leitor de tela anunciar. */
function FormError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm font-medium text-destructive">
      {message}
    </p>
  );
}

/** Mesmo texto do campo para os dois diálogos: nome, vazio ou longo, com a frase do schema. */
const firstMessage = (error: { issues: { message: string }[] }) => error.issues[0]?.message ?? "Confira os dados.";

export function AddRoleDialog({ eventId, onClose, onChanged }: { eventId: string; onClose: () => void; onChanged: () => void }) {
  const ids = { catalog: useId(), name: useId(), slots: useId(), prize: useId(), error: useId() };
  const [catalog, setCatalog] = useState<EventRoleDto[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  /** Sobe a cada "Tentar de novo", para buscar o catálogo outra vez. */
  const [attempt, setAttempt] = useState(0);
  /** `""` = nome livre; id = role do catálogo. */
  const [pick, setPick] = useState("");
  const [name, setName] = useState("");
  const [slots, setSlots] = useState("1");
  const [prize, setPrize] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchEventRoles()
      .then(setCatalog)
      .catch((e: unknown) => setCatalogError(errorText(e, "Não consegui carregar o catálogo de roles.")));
  }, [attempt]);

  function retryCatalog() {
    setCatalogError(null);
    setAttempt((n) => n + 1);
  }

  const loading = catalog === null && catalogError === null;
  const freeName = pick === "";

  async function save() {
    if (busy || loading) return;
    const parsed = eventRoleAddSchema.safeParse({
      roleId: freeName ? undefined : pick,
      name: freeName ? name : undefined,
      slots: Number(slots),
      buffunfaValue: prize.trim() === "" ? "0" : prize.trim(),
    });
    if (!parsed.success) {
      setError(firstMessage(parsed.error));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.addEventRole(eventId, { roleId: parsed.data.roleId, name: parsed.data.name, slots: parsed.data.slots, buffunfaValue: String(parsed.data.buffunfaValue ?? 0n) });
      toast.success(`Role adicionada: ${parsed.data.name ?? catalog?.find((r) => r.id === pick)?.name ?? ""}`);
      onChanged();
      onClose();
    } catch (e) {
      setError(errorText(e, "Não consegui adicionar a role."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adicionar role</DialogTitle>
          <DialogDescription>Vale só para este evento. O template não muda.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={ids.catalog}>Role</Label>
            <select
              id={ids.catalog}
              value={pick}
              disabled={busy || loading || catalogError !== null}
              onChange={(e) => setPick(e.target.value)}
              className="h-11 rounded-md border bg-background px-2.5 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 md:text-sm"
              aria-describedby={error ? ids.error : undefined}
            >
              <option value="">Outro nome…</option>
              {catalog?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            {loading && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                Carregando roles…
              </p>
            )}
            {catalogError && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p role="alert" className="min-w-0 flex-1 text-xs font-medium text-destructive">
                  {catalogError} Dá para digitar o nome.
                </p>
                <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" onClick={retryCatalog}>
                  Tentar de novo
                </Button>
              </div>
            )}
          </div>

          {freeName && (
            <div className="grid gap-1.5">
              <Label htmlFor={ids.name}>Nome da role</Label>
              <Input id={ids.name} autoFocus value={name} disabled={busy} maxLength={EVENT_ROLE_NAME_MAX} onChange={(e) => setName(e.target.value)} className="h-11 sm:h-9" />
            </div>
          )}

          <div className="grid grid-cols-2 items-start gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={ids.slots}>Vagas</Label>
              <Input
                id={ids.slots}
                type="number"
                inputMode="numeric"
                min={1}
                max={EVENT_PARTY_SIZE_MAX}
                value={slots}
                disabled={busy}
                onChange={(e) => setSlots(e.target.value)}
                className="num h-11 sm:h-9"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={ids.prize}>Prêmio (BUF)</Label>
              <Input
                id={ids.prize}
                inputMode="numeric"
                value={prize}
                disabled={busy}
                onChange={(e) => setPrize(e.target.value)}
                aria-describedby={`${ids.prize}-hint`}
                className="num h-11 sm:h-9"
              />
              <p id={`${ids.prize}-hint`} className="text-xs text-muted-foreground">
                Até {BUFFUNFA_ROLE_MAX.toString()}. Zero: a role não paga.
              </p>
            </div>
          </div>

          <FormError id={ids.error} message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" className="h-11 sm:h-9" disabled={busy || loading}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? "Adicionando…" : "Adicionar role"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RenameRoleDialog({ eventId, role, onClose, onChanged }: { eventId: string; role: RoleView; onClose: () => void; onChanged: () => void }) {
  const ids = { name: useId(), error: useId() };
  const [name, setName] = useState(role.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (busy) return;
    const parsed = eventRoleRenameSchema.safeParse({ name });
    if (!parsed.success) {
      setError(firstMessage(parsed.error));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.renameEventRole(eventId, role.slotId, parsed.data.name);
      toast.success(`Role renomeada: ${parsed.data.name}`);
      onChanged();
      onClose();
    } catch (e) {
      setError(errorText(e, "Não consegui renomear a role."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Renomear {role.name}</DialogTitle>
          <DialogDescription>{role.confirmed + role.waitlist > 0 ? "Quem está inscrito continua na role e passa a ver o nome novo." : "A role continua com as mesmas vagas."}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={ids.name}>Nome</Label>
            <Input
              id={ids.name}
              autoFocus
              value={name}
              disabled={busy}
              maxLength={EVENT_ROLE_NAME_MAX}
              onChange={(e) => {
                setError(null);
                setName(e.target.value);
              }}
              aria-invalid={error !== null}
              aria-describedby={error ? ids.error : undefined}
              className="h-11 sm:h-9"
            />
          </div>
          <FormError id={ids.error} message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" className="h-11 sm:h-9" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? "Salvando…" : "Salvar nome"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirmação de remover. Com gente inscrita **não há botão de confirmar**: a frase diz quantas pessoas
 * mover, e a única saída é fechar. Quem tira a role com inscritos antes precisa mover cada um.
 */
export function RemoveRoleDialog({ eventId, role, onClose, onChanged }: { eventId: string; role: RoleView; onClose: () => void; onChanged: () => void }) {
  const ids = { error: useId() };
  const active = role.confirmed + role.waitlist;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (busy || active > 0) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeEventRole(eventId, role.slotId);
      toast.success(`Role removida: ${role.name}`);
      onChanged();
      onClose();
    } catch (e) {
      setError(errorText(e, "Não consegui remover a role."));
    } finally {
      setBusy(false);
    }
  }

  const people = active === 1 ? "1 pessoa" : `${active} pessoas`;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remover {role.name}?</DialogTitle>
          <DialogDescription>
            {active > 0
              ? `Há ${people} em ${role.name}. Mova ${active === 1 ? "essa pessoa" : `essas ${active} pessoas`} para outra role antes de remover.`
              : "A role sai da lista do evento. O histórico de quem já saiu dela continua no evento."}
          </DialogDescription>
        </DialogHeader>
        <FormError id={ids.error} message={error} />
        <DialogFooter>
          <Button variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={onClose}>
            {active > 0 ? "Entendi" : "Cancelar"}
          </Button>
          {active === 0 && (
            <Button variant="destructive" className="h-11 sm:h-9" disabled={busy} onClick={() => void remove()}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? "Removendo…" : "Remover role"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
