import type { EventDto, EventMemberDto, EventSignupCandidateDto, EventSignupListItemDto } from "@albion-hub/shared";
import { Check, Crown, Loader2, MoreHorizontal, Search, UserMinus, UserPlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { nickOf, type RoleView } from "@/lib/events";
import { allRolesFull, chargeButtonLabel, chargeTitle, needsConfirmation, removeLines, runningTargets, searchTerm, type RunningTarget } from "@/lib/running-roster";
import { cn } from "@/lib/utils";

/**
 * Lista de inscritos com o evento em andamento (TASK-093, parte 2). Cada pessoa ganha um menu
 * (`Ações de <nick>`); quem está na espera ganha também o botão `Dar vaga`. A taxa é avisada antes de
 * cobrar e tirar alguém sempre confirma. Os ids abaixo são o que o foco usa para voltar a um lugar útil.
 */

/** Seção de uma role: recebe o foco quando a linha que estava com ele some. */
export const sectionId = (slotId: string): string => `role-section-${slotId}`;
/** Botão do menu de uma linha; some quando a pessoa muda de lugar, e aí o foco vai para a seção. */
export const rowTriggerId = (signupId: string): string => `running-actions-${signupId}`;
/** Botão `Dar vaga` de quem está na espera. */
export const acceptTriggerId = (signupId: string): string => `running-accept-${signupId}`;
export const ADD_TRIGGER_ID = "running-add-trigger";

/** Chave de quem está ocupado: a pessoa (userId) ou a adição em curso. Uma gravação por chave por vez. */
const ADD_KEY = "add";

/** Itens de menu com alvo de 44px no celular (regra de toque do painel). */
const ITEM = "min-h-11 sm:min-h-0";

export interface FocusTarget {
  trigger: string;
  section: string;
}

/** Foco depois de uma gravação que mexe na lista: o gatilho, se ainda existe, ou a seção de destino. */
function focusFirst(focus: FocusTarget): void {
  (document.getElementById(focus.trigger) ?? document.getElementById(focus.section))?.focus();
}

/** Ação que espera confirmação: dar vaga cobrando taxa, ou tirar alguém (sempre). */
export type ConfirmTarget = { kind: "accept"; signup: EventSignupListItemDto; target: RunningTarget } | { kind: "remove"; signup: EventSignupListItemDto };

/**
 * Gravações da lista em andamento. Uma por pessoa por vez: clique duplo não manda dois pedidos. Erro
 * mostra a frase da API (toast) e a lista é recarregada. Sucesso devolve o foco depois que a lista nova
 * chega, para o foco não cair num nó que já saiu da tela.
 */
export function useRunningActions({ event, members, dataKey, refresh }: { event: EventDto; members: EventMemberDto[]; dataKey: unknown; refresh: () => void }) {
  const [busy, setBusy] = useState<string[]>([]);
  const busyRef = useRef<Set<string>>(new Set());
  const pendingFocus = useRef<{ focus: FocusTarget; until: number } | null>(null);

  // A lista chegou de novo: aplica o foco pendente, se a gravação que o pediu ainda estiver valendo.
  useEffect(() => {
    const next = pendingFocus.current;
    pendingFocus.current = null;
    if (next && next.until > Date.now()) focusFirst(next.focus);
  }, [dataKey]);

  async function run(key: string, focus: FocusTarget, request: () => Promise<unknown>, success: string): Promise<boolean> {
    if (busyRef.current.has(key)) return false;
    busyRef.current.add(key);
    setBusy([...busyRef.current]);
    let ok = false;
    try {
      await request();
      toast.success(success);
      pendingFocus.current = { focus, until: Date.now() + 4000 };
      ok = true;
    } catch (e) {
      toast.error(errorText(e, "Não foi possível mudar a lista."));
    } finally {
      busyRef.current.delete(key);
      setBusy([...busyRef.current]);
      refresh();
    }
    return ok;
  }

  const nick = (userId: string) => nickOf(userId, members);

  return {
    busy: (key: string) => busy.includes(key),
    /** Troca de role de confirmado (ou de quem está na espera, por outra role). Nunca cobra. */
    change: (signup: EventSignupListItemDto, target: RunningTarget) =>
      run(
        signup.userId,
        { trigger: rowTriggerId(signup.id), section: sectionId(target.slotId) },
        () => api.moveEventSignup(event.id, signup.userId, { target: "role", slotId: target.slotId }),
        `${nick(signup.userId)} foi para ${target.name}`,
      ),
    /** Dá a vaga da espera. Cobra de novo se a taxa foi devolvida no início; a presença conta a partir daqui. */
    accept: (signup: EventSignupListItemDto, target: RunningTarget) =>
      run(
        signup.userId,
        { trigger: acceptTriggerId(signup.id), section: sectionId(target.slotId) },
        () => api.moveEventSignup(event.id, signup.userId, { target: "role", slotId: target.slotId }),
        `${nick(signup.userId)} entrou em ${target.name}. A presença conta a partir de agora.`,
      ),
    /** Tira do evento. Ninguém sobe da espera e a taxa paga não volta. */
    remove: (signup: EventSignupListItemDto) =>
      run(
        signup.userId,
        { trigger: rowTriggerId(signup.id), section: sectionId(signup.slotId) },
        () => api.removeEventSignup(event.id, signup.userId),
        `${nick(signup.userId)} saiu do evento. Ninguém subiu da espera.`,
      ),
    /** Adiciona quem não estava inscrito. Vale para a pessoa escolhida na busca. */
    add: (candidate: EventSignupCandidateDto, target: RoleView) =>
      run(
        ADD_KEY,
        { trigger: ADD_TRIGGER_ID, section: sectionId(target.slotId) },
        () => api.addLateEventSignup(event.id, candidate.userId, target.slotId),
        `${candidate.name} entrou em ${target.name}. A presença conta a partir de agora.`,
      ),
  };
}

/** O que a lista de cada role recebe para desenhar as ações da pessoa; quem decide confirmar é a tela do evento. */
export interface RunningRosterControls {
  busy: (key: string) => boolean;
  canTransfer: boolean;
  onChange: (signup: EventSignupListItemDto, target: RunningTarget) => void;
  onAccept: (signup: EventSignupListItemDto, target: RunningTarget) => void;
  onRemove: (signup: EventSignupListItemDto) => void;
}

/** Linha de quem está na lista com o evento em andamento: nome e o que dá para fazer com a pessoa. */
export function RunningSignupRow({
  signup,
  nick,
  isOwner,
  roles,
  busy,
  canTransfer,
  onChange,
  onAccept,
  onRemove,
  onTransfer,
}: {
  signup: EventSignupListItemDto;
  nick: string;
  isOwner: boolean;
  roles: RoleView[];
  busy: boolean;
  canTransfer: boolean;
  onChange: (target: RunningTarget) => void;
  onAccept: (target: RunningTarget) => void;
  onRemove: () => void;
  onTransfer: () => void;
}) {
  const waiting = signup.status === "waitlist";
  const targets = runningTargets(signup, roles);

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="min-w-0 flex-1 truncate text-sm">
        {waiting && <span className="num mr-1.5 text-muted-foreground">{signup.position}º</span>}
        {nick}
        {isOwner && <Crown className="ml-1.5 inline size-3.5 text-muted-foreground" aria-label="caller do evento" />}
      </span>
      <span className="flex items-center gap-1.5">
        {waiting && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button id={acceptTriggerId(signup.id)} size="sm" className="h-11 sm:h-8" disabled={busy} aria-label={`Dar vaga a ${nick}`}>
                <Check />
                Dar vaga
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel className="truncate">Dar vaga a {nick} em</DropdownMenuLabel>
              {targets.map((target) => (
                <DropdownMenuItem key={target.slotId} disabled={target.full} className={cn(ITEM, "justify-between")} onSelect={() => onAccept(target)}>
                  <span>
                    {target.name}
                    {target.own && <span className="text-muted-foreground"> · da espera</span>}
                  </span>
                  {target.full && <span className="text-muted-foreground">lotada</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button id={rowTriggerId(signup.id)} variant="outline" size="icon" className="press size-11 sm:size-9" disabled={busy} aria-label={`Ações de ${nick}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel className="truncate">{nick}</DropdownMenuLabel>
            {!waiting && (
              <>
                <DropdownMenuLabel>Trocar de role</DropdownMenuLabel>
                {targets.map((target) => (
                  <DropdownMenuItem key={target.slotId} disabled={target.full} className={cn(ITEM, "justify-between")} onSelect={() => onChange(target)}>
                    <span>{target.name}</span>
                    {target.full && <span className="text-muted-foreground">lotada</span>}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </>
            )}
            {canTransfer && !isOwner && (
              <DropdownMenuItem className={ITEM} onSelect={onTransfer}>
                <Crown />
                Passar o comando
              </DropdownMenuItem>
            )}
            {canTransfer && !isOwner && <DropdownMenuSeparator />}
            <DropdownMenuItem variant="destructive" className={ITEM} onSelect={onRemove}>
              <UserMinus />
              Tirar do evento
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </li>
  );
}

/**
 * Diálogo de confirmação: cobrança no aceite (quando a taxa volta a ser cobrada) ou tirar alguém. O
 * botão repete o valor e o nome, então quem clica sabe o que vai acontecer. Não fecha durante a gravação.
 */
export function RunningConfirmDialog({
  pending,
  nick,
  fee,
  busy,
  onClose,
  onConfirm,
}: {
  pending: ConfirmTarget;
  nick: string;
  fee: bigint;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const accept = pending.kind === "accept";
  const lines = accept ? [chargeTitle(nick, fee)] : removeLines({ confirmed: pending.signup.status === "confirmed", fee });
  /** Quem abriu: o botão da linha (ou o da espera). Se a linha saiu, a seção da role de destino. */
  const returnFocus: FocusTarget = accept
    ? { trigger: acceptTriggerId(pending.signup.id), section: sectionId(pending.target.slotId) }
    : { trigger: rowTriggerId(pending.signup.id), section: sectionId(pending.signup.slotId) };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent onCloseAutoFocus={(e) => { e.preventDefault(); focusFirst(returnFocus); }}>
        <DialogHeader>
          <DialogTitle>{accept ? `Dar a vaga a ${nick}?` : `Tirar ${nick} do evento?`}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1">
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button variant={accept ? "default" : "destructive"} autoFocus disabled={busy} onClick={onConfirm}>
            {busy && <Loader2 className="animate-spin" />}
            {accept ? chargeButtonLabel(fee) : `Tirar ${nick}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Adicionar quem não estava inscrito. Busca com atraso de 250ms, e resposta de termo antigo é ignorada.
 * Passos: achar a pessoa, escolher a role com vaga (lotada aparece desabilitada), e confirmar a taxa se
 * ela existir. Quando todas as roles estão lotadas, a busca nem abre: a tela manda abrir vaga antes.
 */
export function AddSignupDialog({
  eventId,
  roles,
  fee,
  busy,
  onAdd,
  onClose,
}: {
  eventId: string;
  roles: RoleView[];
  fee: bigint;
  busy: boolean;
  onAdd: (candidate: EventSignupCandidateDto, role: RoleView) => Promise<boolean>;
  onClose: () => void;
}) {
  const searchId = useId();
  const [raw, setRaw] = useState("");
  const term = searchTerm(raw);
  const [retry, setRetry] = useState(0);
  const [found, setFound] = useState<{ term: string; list: EventSignupCandidateDto[] } | null>(null);
  const [failed, setFailed] = useState<{ term: string; message: string } | null>(null);
  const [picked, setPicked] = useState<EventSignupCandidateDto | null>(null);
  const [confirmRole, setConfirmRole] = useState<RoleView | null>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const allFull = allRolesFull(roles);

  useEffect(() => {
    if (!term) return;
    let alive = true;
    // Espera a pessoa parar de digitar: busca por tecla é pedido jogado fora.
    const timer = setTimeout(() => {
      api
        .searchEventCandidates(eventId, term)
        .then((res) => alive && setFound({ term, list: res.candidates }))
        .catch((e: unknown) => alive && setFailed({ term, message: errorText(e, "Não foi possível buscar agora.") }));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [term, eventId, retry]);

  // Resposta só vale para o termo que está na caixa agora; de termo antigo a tela mostra "Procurando…".
  const current = found?.term === term ? found : null;
  const error = failed?.term === term ? failed : null;
  const searching = term !== null && current === null && error === null;

  function retrySearch() {
    setFailed(null);
    setRetry((n) => n + 1);
  }

  async function submit(role: RoleView) {
    if (!picked) return;
    const ok = await onAdd(picked, role);
    // Não deu: a pessoa continua escolhida, e o foco volta ao passo para ela escolher outra role.
    if (!ok) stepRef.current?.focus();
  }

  function chooseRole(role: RoleView) {
    if (!picked || busy || role.full) return;
    if (needsConfirmation("add", picked.chargeOnAdd)) setConfirmRole(role);
    else void submit(role);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusFirst({ trigger: ADD_TRIGGER_ID, section: "" });
        }}
      >
        <DialogHeader>
          <DialogTitle>Adicionar pessoa</DialogTitle>
          <DialogDescription>Quem não está inscrito entra pelo painel. A presença conta a partir de agora.</DialogDescription>
        </DialogHeader>

        <div ref={stepRef} tabIndex={-1} className="space-y-3 outline-none">
          {allFull ? (
            <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
              Todas as roles estão lotadas. Use Mudar vagas numa role para abrir uma vaga antes de adicionar alguém.
            </p>
          ) : picked === null ? (
            <>
              <div>
                <Label htmlFor={searchId}>Nick da pessoa</Label>
                <div className="relative mt-1.5">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input id={searchId} autoFocus value={raw} onChange={(e) => setRaw(e.target.value)} maxLength={64} placeholder="Nick ou usuário do Discord" className="pl-9" />
                </div>
              </div>
              <SearchResults
                term={term}
                searching={searching}
                error={error?.message ?? null}
                list={current?.list ?? null}
                onRetry={retrySearch}
                onPick={(candidate) => setPicked(candidate)}
              />
            </>
          ) : confirmRole === null ? (
            <div className="space-y-3">
              <p className="text-sm">
                Escolha a role de <span className="font-medium">{picked.name}</span>.
              </p>
              <div className="grid gap-2">
                {roles.map((role) => (
                  <Button
                    key={role.slotId}
                    variant="outline"
                    className="h-11 justify-between aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:hover:bg-background aria-disabled:active:transform-none"
                    aria-disabled={role.full || busy ? true : undefined}
                    onClick={() => chooseRole(role)}
                  >
                    <span>{role.name}</span>
                    <span className="num text-xs text-muted-foreground">{role.full ? "lotada" : `${role.free} ${role.free === 1 ? "livre" : "livres"}`}</span>
                  </Button>
                ))}
              </div>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPicked(null)}>
                Escolher outra pessoa
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">{chargeTitle(picked.name, fee)}</p>
              <p className="text-xs text-muted-foreground">Vai para {confirmRole.name}.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => setConfirmRole(null)}>
                  Voltar
                </Button>
                <Button disabled={busy} onClick={() => void submit(confirmRole)}>
                  {busy && <Loader2 className="animate-spin" />}
                  {chargeButtonLabel(fee)}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Resultado da busca de quem adicionar: um estado por vez (nada, procurando, erro, vazio ou lista). */
function SearchResults({
  term,
  searching,
  error,
  list,
  onRetry,
  onPick,
}: {
  term: string | null;
  searching: boolean;
  error: string | null;
  list: EventSignupCandidateDto[] | null;
  onRetry: () => void;
  onPick: (candidate: EventSignupCandidateDto) => void;
}) {
  if (term === null) return <p className="px-1 py-2 text-sm text-muted-foreground">Digite pelo menos duas letras do nick.</p>;
  if (searching)
    return (
      <p role="status" className="flex items-center gap-2 px-1 py-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Procurando…
      </p>
    );
  if (error)
    return (
      <div role="alert" className="space-y-2 px-1 py-2 text-sm">
        <p className="text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Tentar de novo
        </Button>
      </div>
    );
  if (list === null || list.length === 0) return <p className="px-1 py-2 text-sm text-muted-foreground">Ninguém encontrado com esse nome. Quem já está inscrito não aparece aqui.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {list.map((candidate) => (
        <li key={candidate.userId}>
          <button type="button" className="press flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-accent" onClick={() => onPick(candidate)}>
            <span className="min-w-0 truncate font-medium">{candidate.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{candidate.chargeOnAdd ? "Cobra a taxa" : "Escolher"}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Botão do painel que abre a adição; fica no topo da lista de inscritos, só com o evento em andamento. */
export function AddSignupButton({ onClick }: { onClick: () => void }) {
  return (
    <Button id={ADD_TRIGGER_ID} variant="outline" size="sm" className="h-11 sm:h-8" onClick={onClick}>
      <UserPlus />
      Adicionar pessoa
    </Button>
  );
}
