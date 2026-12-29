import type { EventDto, EventMemberDto, EventSignupCandidateDto, EventSignupListItemDto } from "@albion-hub/shared";
import { addSearchEmptyText, CALL_ONLY_HINT } from "@/lib/running-roster";
import { Check, Crown, Loader2, MoreHorizontal, Search, UserMinus, UserPlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InviteCopyButton, NickCopy, NoNickNote } from "@/components/invite-copy";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { nickOf, type RoleView } from "@/lib/events";
import {
  addFeeLabel,
  allRolesFull,
  chargeButtonLabel,
  chargeTitle,
  hasChangeTargets,
  needsConfirmation,
  removeLines,
  runningTargets,
  searchTerm,
  type RunningTarget,
} from "@/lib/running-roster";
import { cn } from "@/lib/utils";

/**
 * Lista de inscritos com o evento em andamento (TASK-093, parte 2). Cada pessoa ganha um menu
 * (`Ações de <nick>`); quem está na espera ganha também o botão `Dar vaga`. A taxa é avisada antes de
 * cobrar e tirar alguém sempre confirma. Erro de gravação fica dentro do diálogo, que continua aberto.
 * Os ids abaixo são o que o foco usa para voltar a um lugar útil.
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

/** Itens de menu com alvo de 44px no celular. Lotada não some por opacidade: o texto fica legível. */
const ITEM = "data-[disabled]:opacity-100 data-[disabled]:text-muted-foreground";
/**
 * Menu com altura até o espaço disponível e rolagem: uma role a mais não corta a lista. No celular, desconta
 * a barra inferior fixa (~4,5rem + safe-area), senão "Tirar do evento" fica embaixo dela sem rolagem.
 */
const MENU = "max-h-[min(calc(var(--radix-dropdown-menu-content-available-height)_-_4.5rem_-_env(safe-area-inset-bottom)),70dvh)] md:max-h-[min(var(--radix-dropdown-menu-content-available-height),70dvh)] overflow-y-auto";
/** Botões de diálogo com alvo de 44px no celular. */
const DIALOG_BUTTON = "h-11 sm:h-9";
/** Quebra o nome longo no celular; no desktop corta com reticências (o nome inteiro vai no `title`). */
const NAME = "min-w-0 flex-1 [overflow-wrap:anywhere] sm:truncate sm:[overflow-wrap:normal]";
/** Nome em rótulo de menu e em título de diálogo: quebra no celular, como NAME. */
const NICK_TEXT = "[overflow-wrap:anywhere] sm:truncate sm:[overflow-wrap:normal]";
/** Seção que recebe o foco: anel visível no foco do teclado, sem contorno padrão. */
export const SECTION_FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-md";

export interface FocusTarget {
  trigger: string;
  section: string;
}

/** Foco depois de uma gravação que mexe na lista: o gatilho, se ainda existe, ou a seção de destino. */
function focusFirst(focus: FocusTarget): void {
  (document.getElementById(focus.trigger) ?? document.getElementById(focus.section))?.focus();
}

/** Resultado de uma gravação. `message` vazio = pedido repetido que foi ignorado, sem aviso. */
export type Outcome = { ok: true } | { ok: false; message: string };

/** Erro de gravação fora de diálogo vira toast; dentro de diálogo, a própria tela mostra. */
export function toastFailure(outcome: Outcome): void {
  if (!outcome.ok && outcome.message) toast.error(outcome.message);
}

/** Ação que espera confirmação: dar vaga cobrando taxa, ou tirar alguém (sempre). */
export type ConfirmTarget = { kind: "accept"; signup: EventSignupListItemDto; target: RunningTarget } | { kind: "remove"; signup: EventSignupListItemDto };

/**
 * Gravações da lista em andamento. Uma por pessoa por vez: clique duplo não manda dois pedidos. Sucesso
 * devolve o foco depois que a lista nova chega, para o foco não cair num nó que já saiu da tela. Toda
 * gravação termina com `refresh`, que deve recarregar a lista **e** a contagem de vagas da tela.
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

  async function run(key: string, focus: FocusTarget, request: () => Promise<unknown>, success: string): Promise<Outcome> {
    if (busyRef.current.has(key)) return { ok: false, message: "" };
    busyRef.current.add(key);
    setBusy([...busyRef.current]);
    let outcome: Outcome;
    try {
      await request();
      toast.success(success);
      pendingFocus.current = { focus, until: Date.now() + 4000 };
      outcome = { ok: true };
    } catch (e) {
      outcome = { ok: false, message: errorText(e, "Não foi possível mudar a lista.") };
    } finally {
      busyRef.current.delete(key);
      setBusy([...busyRef.current]);
      refresh();
    }
    return outcome;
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
  /** Evento com taxa: a faixa da espera muda de texto e o aceite cobra de novo. */
  hasFee: boolean;
  onChange: (signup: EventSignupListItemDto, target: RunningTarget) => void;
  onAccept: (signup: EventSignupListItemDto, target: RunningTarget) => void;
  onRemove: (signup: EventSignupListItemDto) => void;
}

/** Linha de quem está na lista com o evento em andamento: nome e o que dá para fazer com a pessoa. */
export function RunningSignupRow({
  signup,
  nick,
  gameNick,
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
  /** Nick do jogo aprovado, ou nulo: é dele que sai o `/invite`. */
  gameNick: string | null;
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
  const changeTargets = waiting ? [] : targets;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5" aria-busy={busy || undefined}>
      <span className={cn(NAME, "basis-full text-sm sm:basis-auto")}>
        {waiting && <span className="num mr-1.5 text-muted-foreground">{signup.position}º</span>}
        <NickCopy nick={nick} gameNick={gameNick} />
        {isOwner && <Crown role="img" className="ml-1.5 inline size-3.5 text-muted-foreground" aria-label="caller do evento" />}
      </span>
      <span className="flex items-center gap-1.5">
        {gameNick ? <InviteCopyButton userId={signup.userId} gameNick={gameNick} /> : <NoNickNote />}
        {waiting && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button id={acceptTriggerId(signup.id)} variant="outline" size="sm" className="h-11 sm:h-8" disabled={busy} aria-label={`Dar vaga a ${nick}`}>
                {busy ? <Loader2 className="animate-spin" /> : <Check />}
                Dar vaga
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className={MENU}>
              <DropdownMenuLabel className={NICK_TEXT}>Dar vaga a {nick} em</DropdownMenuLabel>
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
              {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className={MENU}>
            <DropdownMenuLabel className={NICK_TEXT}>{nick}</DropdownMenuLabel>
            {hasChangeTargets(changeTargets) && (
              <>
                <DropdownMenuLabel>Trocar de role</DropdownMenuLabel>
                {changeTargets.map((target) => (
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
 * Diálogo de confirmação: cobrança no aceite (quando a taxa volta a ser cobrada) ou tirar alguém. Abre
 * com o foco em "Voltar", nunca no botão que cobra ou tira. Erro de gravação aparece aqui dentro e o
 * diálogo continua aberto com "Tentar de novo". Se a pessoa já não está na situação que o diálogo
 * pedia (saiu, ou já tem vaga), só "Voltar" faz sentido.
 */
export function RunningConfirmDialog({
  pending,
  nick,
  fee,
  busy,
  error,
  gone,
  onClose,
  onConfirm,
}: {
  pending: ConfirmTarget;
  nick: string;
  fee: bigint;
  busy: boolean;
  error: string | null;
  gone: boolean;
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
          <DialogTitle className={NICK_TEXT}>{accept ? `Dar a vaga a ${nick}?` : `Tirar ${nick} do evento?`}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1">
              {lines.map((line) => (
                <p key={line} className="[overflow-wrap:anywhere]">
                  {line}
                </p>
              ))}
            </div>
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {gone && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            A lista mudou enquanto este diálogo estava aberto. Feche e confira quem está na lista.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" autoFocus className={DIALOG_BUTTON} disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          {!gone && (
            <Button variant={accept ? "default" : "destructive"} className={DIALOG_BUTTON} disabled={busy} onClick={onConfirm}>
              {busy && <Loader2 className="animate-spin" />}
              {error ? "Tentar de novo" : accept ? chargeButtonLabel(fee) : `Tirar ${nick}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Adicionar quem não estava inscrito. Busca com atraso de 250ms, e resposta de termo antigo é ignorada.
 * Passos: achar a pessoa, escolher a role com vaga (lotada aparece desabilitada), e confirmar a taxa se
 * ela existir. Erro de gravação fica no passo, com "Tentar de novo" ou "Voltar". Quando todas as roles
 * estão lotadas, a busca nem abre: a tela manda abrir vaga antes.
 */
export function AddSignupDialog({
  eventId,
  roles,
  fee,
  busy,
  isListed,
  callOnly,
  onAdd,
  onClose,
}: {
  eventId: string;
  roles: RoleView[];
  fee: bigint;
  busy: boolean;
  /** Quem só conduz o evento: a busca acha só quem está na call agora (TASK-093). Staff e admin: `false`. */
  callOnly: boolean;
  /** Quem já está inscrito neste evento: se a pessoa escolhida entrou em outro lugar, só "Voltar" faz sentido. */
  isListed: (userId: string) => boolean;
  onAdd: (candidate: EventSignupCandidateDto, role: RoleView) => Promise<Outcome>;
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
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastRole, setLastRole] = useState<RoleView | null>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const allFull = allRolesFull(roles);
  const listed = picked !== null && isListed(picked.userId);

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
  const searchError = failed?.term === term ? failed : null;
  const searching = term !== null && current === null && searchError === null;

  function retrySearch() {
    setFailed(null);
    setRetry((n) => n + 1);
  }

  async function submit(role: RoleView) {
    if (!picked || sending) return;
    setError(null);
    setLastRole(role);
    setSending(role.slotId);
    const outcome = await onAdd(picked, role);
    setSending(null);
    if (outcome.ok) return;
    // Pedido repetido ignorado: nada a mostrar. Erro de verdade fica no passo, com a opção de tentar de novo.
    if (outcome.message) setError(outcome.message);
    stepRef.current?.focus();
  }

  function chooseRole(role: RoleView) {
    if (!picked || busy || sending || role.full) return;
    setError(null);
    if (needsConfirmation("add", picked.chargeOnAdd)) setConfirmRole(role);
    else void submit(role);
  }

  function backToSearch() {
    setPicked(null);
    setConfirmRole(null);
    setError(null);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && !sending && onClose()}>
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

        <div ref={stepRef} tabIndex={-1} className={cn("space-y-3", SECTION_FOCUS)}>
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
                {callOnly && <p className="mt-1.5 text-xs text-muted-foreground">{CALL_ONLY_HINT}</p>}
              </div>
              <SearchResults
                term={term}
                searching={searching}
                error={searchError?.message ?? null}
                list={current?.list ?? null}
                fee={fee}
                callOnly={callOnly}
                onRetry={retrySearch}
                onPick={(candidate) => setPicked(candidate)}
              />
            </>
          ) : confirmRole === null ? (
            <div className="space-y-3" aria-busy={sending !== null || undefined}>
              <p className="text-sm">
                Escolha a role de <span className="font-medium">{picked.name}</span>.
              </p>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {listed && !error && (
                <p role="status" className="text-sm text-muted-foreground">
                  Essa pessoa já entrou na lista. Feche e confira quem está inscrito.
                </p>
              )}
              <div className="grid gap-2">
                {roles.map((role) => (
                  <Button
                    key={role.slotId}
                    variant="outline"
                    className="h-11 justify-between aria-disabled:cursor-not-allowed aria-disabled:bg-muted aria-disabled:text-muted-foreground aria-disabled:hover:bg-muted aria-disabled:active:transform-none"
                    aria-disabled={role.full || busy || sending !== null ? true : undefined}
                    onClick={() => chooseRole(role)}
                  >
                    <span>{role.name}</span>
                    <span className="num inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      {sending === role.slotId && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                      {role.full ? "lotada" : `${role.free} ${role.free === 1 ? "livre" : "livres"}`}
                    </span>
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {error && !listed && lastRole && (
                  <Button className={DIALOG_BUTTON} disabled={sending !== null} onClick={() => void submit(lastRole)}>
                    Tentar de novo
                  </Button>
                )}
                <Button variant="ghost" className={cn(DIALOG_BUTTON, "px-0")} disabled={sending !== null} onClick={backToSearch}>
                  {error ? "Voltar" : "Escolher outra pessoa"}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3" aria-busy={sending !== null || undefined}>
              <p className="text-sm">{chargeTitle(picked.name, fee)}</p>
              <p className="text-xs text-muted-foreground">Vai para {confirmRole.name}.</p>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {listed && !error && (
                <p role="status" className="text-sm text-muted-foreground">
                  Essa pessoa já entrou na lista. Feche e confira quem está inscrito.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" autoFocus className={DIALOG_BUTTON} disabled={sending !== null} onClick={() => { setConfirmRole(null); setError(null); }}>
                  Voltar
                </Button>
                {!listed && (
                  <Button className={DIALOG_BUTTON} disabled={sending !== null} onClick={() => void submit(confirmRole)}>
                    {sending !== null && <Loader2 className="animate-spin" />}
                    {error ? "Tentar de novo" : chargeButtonLabel(fee)}
                  </Button>
                )}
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
  fee,
  callOnly,
  onRetry,
  onPick,
}: {
  term: string | null;
  searching: boolean;
  error: string | null;
  list: EventSignupCandidateDto[] | null;
  fee: bigint;
  callOnly: boolean;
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
        <Button variant="outline" size="sm" className="h-11 sm:h-8" onClick={onRetry}>
          Tentar de novo
        </Button>
      </div>
    );
  if (list === null || list.length === 0) return <p className="px-1 py-2 text-sm text-muted-foreground">{addSearchEmptyText(callOnly)}</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {list.map((candidate) => (
        <li key={candidate.userId}>
          <button type="button" className="press flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-accent" onClick={() => onPick(candidate)}>
            <span className={cn(NAME, "font-medium")} title={candidate.name}>
              {candidate.name}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">{addFeeLabel(candidate.chargeOnAdd, fee)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Botão do painel que abre a adição; fica na linha de cabeçalho "Inscritos", só com o evento em andamento. */
export function AddSignupButton({ onClick }: { onClick: () => void }) {
  return (
    <Button id={ADD_TRIGGER_ID} variant="outline" size="sm" className="h-11 sm:h-8" onClick={onClick}>
      <UserPlus />
      Adicionar pessoa
    </Button>
  );
}
