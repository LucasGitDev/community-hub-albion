import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Ban, Check, CircleCheck, Clock, Loader2, RefreshCw, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { BAN_EFFECTS, BAN_NON_EFFECTS, BAN_REASON_MAX_LENGTH, BAN_ROLE_PENDING_REASON, BLACKLIST_LIMITS, validateBanReason, type BanBlacklistView, type BanRoleRemovalView, type BanRoleView } from "@albion-hub/shared";
import { banMember, fetchBanState, retryBanRoles, unbanMember, type AdminMember } from "@/api/members";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  banOutcomeCopy,
  banRoleReportState,
  banRoleSummary,
  rolesAfterRetry,
  type BanOutcomeCopy,
  type BanOutcomeSource,
  UNBAN_ROLES_WARNING,
  UNVERIFIED_ROLES_TEXT,
  unbanRolesText,
} from "@/lib/ban-roles";
import { formatDateTime } from "@/lib/format";
import { banBlacklistCopy, counterState, muralTextHint } from "@/lib/blacklist";
import { useBlacklistMural } from "@/lib/use-blacklist-mural";
import { useCurrentUser } from "@/auth/AuthProvider";

/**
 * Banir e desbanir jogador (TASK-050), com o resultado da remoção de cargos no Discord (TASK-113).
 *
 * Banir é destrutivo e mal compreendido: a janela de banir explica o que acontece e o que **não** acontece.
 * Depois de gravar, o diálogo **não fecha em silêncio**: mostra o que aconteceu com os cargos. O banimento já
 * vale em todos os casos, e o texto diz isso. Enquanto grava, Esc, clique fora e Fechar não fazem nada.
 *
 * O resultado (`notice`) fica no diálogo e não na linha: a linha muda para "banido" logo após banir, e sem essa
 * memória o diálogo trocaria de tela e apagaria a resposta que a staff precisa ler.
 */

type Ban = NonNullable<AdminMember["ban"]>;
type Busy = "retry" | "refresh" | "unban" | null;

/** Resposta mais recente de uma ação. `id` muda a cada resposta: o bloco de resultado remonta e recebe o foco. */
interface Notice {
  memberId: string;
  id: number;
  kind: "ban" | "roles" | "unban" | "gone";
  view: BanRoleRemovalView | null;
  removedRoles: BanRoleView[];
  hadStoredRoles: boolean;
  /** Só no resultado de banir: o que a blacklist fez e o texto do mural que a staff escreveu (vazio = nenhum). */
  blacklist?: { view: BanBlacklistView; publicText: string | null } | null;
}
type NoticeInput = Omit<Notice, "memberId" | "id">;

interface ErrorNote {
  text: string;
  id: number;
}

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return sequence;
};

export function MemberBanDialog({
  member,
  onClose,
  onBanUpdated,
  onUnbanned,
}: {
  member: AdminMember | null;
  onClose: () => void;
  onBanUpdated: (ban: AdminMember["ban"]) => void;
  onUnbanned: () => void;
}) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  // Blacklist é de quem gere a lista (`blacklist:manage`): sem ela, o formulário não tem mural e o resultado não mostra a seção.
  const canBlacklist = useCurrentUser().ability.can("manage", "Blacklist");
  // Guarda o membro da última vez que o diálogo esteve aberto: ao fechar, `member` já é null e o foco precisa de um alvo.
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (member) lastId.current = member.id;
  }, [member]);

  // Enquanto grava, nada fecha o diálogo: a resposta ainda não chegou e fechar agora esconderia o resultado.
  const close = () => {
    if (busy) return;
    setNotice(null);
    onClose();
  };
  const current = member && notice?.memberId === member.id ? notice : null;
  const publish = (input: NoticeInput) => {
    if (!member) return;
    setNotice({ ...input, memberId: member.id, id: nextId() });
  };

  return (
    <Dialog open={member !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        showCloseButton={false}
        onEscapeKeyDown={(e) => busy && e.preventDefault()}
        onPointerDownOutside={(e) => busy && e.preventDefault()}
        onInteractOutside={(e) => busy && e.preventDefault()}
        // O foco inicial é o caminho seguro: "Voltar" na gestão do banido, o motivo no formulário de banir.
        onOpenAutoFocus={(e) => {
          const target = document.querySelector<HTMLElement>('[role="dialog"] [data-initial-focus]');
          if (!target) return;
          e.preventDefault();
          target.focus();
        }}
        // Volta ao "Ações" da linha. O item de menu que abriu o diálogo já saiu do DOM, então o foco nativo se perderia.
        onCloseAutoFocus={(e) => {
          const id = lastId.current;
          if (!id) return;
          e.preventDefault();
          document.querySelector<HTMLElement>(`[data-member-actions="${id}"]`)?.focus();
        }}
      >
        {member &&
          (current?.kind === "gone" ? (
            <GoneDone key={`${member.id}-${current.id}`} member={member} onClose={close} />
          ) : current?.kind === "unban" ? (
            <UnbanDone key={`${member.id}-${current.id}`} member={member} notice={current} onClose={close} />
          ) : member.ban ? (
            <BannedBody key={member.id} member={member} ban={member.ban} notice={current} onNotice={publish} onBanUpdated={onBanUpdated} onUnbanned={onUnbanned} onClose={close} onBusy={setBusy} />
          ) : (
            <BanForm key={member.id} member={member} canBlacklist={canBlacklist} onClose={close} onBusy={setBusy} onBanned={(ban, view, blacklist, publicText) => {
              publish({ kind: "ban", view, removedRoles: [], hadStoredRoles: false, blacklist: blacklist ? { view: blacklist, publicText } : null });
              onBanUpdated(ban);
            }} />
          ))}
      </DialogContent>
    </Dialog>
  );
}

const memberName = (member: AdminMember) => member.gameNick || member.displayName || member.discordUsername;

/** Ação primeiro no DOM: acima de "Voltar" ou "Fechar" no celular, e à direita no desktop, como no resto do painel. */
const FOOTER = "flex-col sm:flex-row-reverse sm:justify-start";
/** A lista é `relative` para prender o texto só de leitor de tela: solto, ele estica a altura do diálogo. */
/** Sombra fixa embaixo da lista que rola: sinal de que há mais itens, com o token de borda do tema. */
const LIST_MORE = "shadow-[inset_0_-12px_12px_-12px_var(--border)]";

/** Título e resumo do resultado. `alert` só para aviso (algo não saiu); sucesso e andamento são `status`. Foco ao aparecer. */
function Announce({ tone, children }: { tone: BanOutcomeCopy["tone"]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref} tabIndex={-1} role={tone === "warning" ? "alert" : "status"} className="space-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </div>
  );
}

/** Erro de uma ação: recebe o foco ao aparecer, para quem usa teclado ou leitor ouvir o motivo. */
function ErrorMessage({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // O erro nasce depois do formulário. "nearest" encosta o erro na borda de baixo, sem o padding do diálogo, e ele parece cortado.
    ref.current?.scrollIntoView({ block: "center" });
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <p ref={ref} role="alert" tabIndex={-1} className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {text}
    </p>
  );
}

/** Altura de botão do painel no desktop; no celular, alvo de 44px. */
const TARGET = "h-auto min-h-11 py-2 whitespace-normal text-center break-words sm:h-9 sm:min-h-0 sm:py-0";
// O título do componente comum reserva folga para o X; este diálogo não tem X, então a folga some (alinha com o texto).
const TITLE = "flex items-start gap-2 px-0 text-left sm:pr-0 [overflow-wrap:anywhere]";

function BanForm({
  member,
  onClose,
  onBanned,
  onBusy,
  canBlacklist,
}: {
  member: AdminMember;
  onClose: () => void;
  onBanned: (ban: Ban, view: BanRoleRemovalView, blacklist: BanBlacklistView | null, publicText: string | null) => void;
  onBusy: (busy: boolean) => void;
  canBlacklist: boolean;
}) {
  const [reason, setReason] = useState("");
  // Texto do mural: vazio por padrão e nunca copiado do motivo (BL7). O motivo é a nota interna.
  const [publicText, setPublicText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNote | null>(null);
  const reasonId = useId();
  const publicTextId = useId();
  const name = memberName(member);
  const check = validateBanReason(reason);
  // Só reclama depois que a pessoa começou a escrever: erro em campo vazio recém-aberto é ruído.
  const fieldError = reason.trim() && !check.ok ? check.error : null;

  async function submit() {
    if (!check.ok) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    // Sem `blacklist:manage` o texto nem sai do formulário: a API recusa (403) e o campo nem existe.
    const text = canBlacklist ? publicText.trim() || null : null;
    try {
      const { ban, roleRemoval, blacklist } = await banMember(member.id, check.reason, text);
      // Gravado: o formulário sai da tela, e o diálogo precisa de novo poder de fechar.
      onBusy(false);
      onBanned({ bannedAt: ban.bannedAt, reason: ban.banReason, byName: ban.bannedByName, roles: roleRemoval.roles }, roleRemoval, blacklist, text);
    } catch (e) {
      // Recusa de banco: nada foi gravado, então o formulário continua preenchido e o erro recebe o foco.
      setError({ text: errorText(e, "Não foi possível banir esse membro"), id: nextId() });
      setBusy(false);
      onBusy(false);
    }
  }

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className={TITLE}>
          <Ban className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0">Banir {name}?</span>
        </DialogTitle>
        <DialogDescription>
          A conta continua na lista, marcada como banida, com o motivo, quem baniu e quando. Dá para desbanir depois.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-3 sm:grid-cols-2">
        <Consequences tone="destructive" title="O que acontece" items={[...BAN_EFFECTS, "Ao desbanir, os cargos tirados não voltam sozinhos."]} />
        <Consequences tone="muted" title="O que não acontece" items={BAN_NON_EFFECTS} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={reasonId}>Motivo do banimento (nota interna)</Label>
        <Textarea
          id={reasonId}
          data-initial-focus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={BAN_REASON_MAX_LENGTH}
          rows={3}
          disabled={busy}
          placeholder="Ex.: roubou o loot do split de 12/09 e saiu do evento sem avisar."
          aria-describedby={`${reasonId}-help`}
          aria-invalid={fieldError !== null}
        />
        <p id={`${reasonId}-help`} className={fieldError ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={fieldError ? "alert" : undefined}>
          {fieldError ?? (canBlacklist ? "Obrigatório. Só a staff vê: fica no histórico do membro e na nota da blacklist, nunca no mural." : "Obrigatório. Só a staff vê: fica no histórico do membro.")}
        </p>
      </div>

      {canBlacklist && <MuralField id={publicTextId} value={publicText} onChange={setPublicText} disabled={busy} />}

      {error && <ErrorMessage key={error.id} text={error.text} />}

      <DialogFooter className={FOOTER}>
        <Button variant="destructive" className={`press ${TARGET}`} disabled={busy || !check.ok} onClick={() => void submit()}>
          {busy ? <Loader2 className="animate-spin" /> : <Ban />}
          {busy ? "Banindo…" : `Banir ${name}`}
        </Button>
        <Button variant="ghost" className={TARGET} onClick={onClose} disabled={busy}>
          Voltar
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Banido: o resultado de banir ou de tentar de novo quando há `notice`, e a gestão do banido quando não há.
 * Os dois usam o mesmo relatório de cargos e as mesmas ações de nova tentativa e atualização.
 */
function BannedBody({
  member,
  ban,
  notice,
  onNotice,
  onBanUpdated,
  onUnbanned,
  onClose,
  onBusy,
}: {
  member: AdminMember;
  ban: Ban;
  notice: Notice | null;
  onNotice: (input: NoticeInput) => void;
  onBanUpdated: (ban: AdminMember["ban"]) => void;
  onUnbanned: () => void;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<ErrorNote | null>(null);
  // Último "Atualizar" devolveu a mesma lista: não dá para afirmar que a remoção segue.
  const [stale, setStale] = useState(false);
  const name = memberName(member);
  const roles = ban.roles;
  const state = banRoleReportState(roles);
  const source: BanOutcomeSource = notice?.kind === "ban" ? "ban" : notice?.kind === "roles" ? "retry" : "list";
  const copy = banOutcomeCopy({ name, source, roles, outcome: notice?.view?.outcome ?? null, message: notice?.view?.message, stale });
  const showRetry = copy ? copy.retry : state === "partial";
  const showRefresh = copy ? copy.refresh : false;
  const legacy = state === "unverified" && notice === null;

  /** Uma ação por vez: enquanto grava, o diálogo não fecha e os botões ficam travados. */
  async function run(kind: Exclude<Busy, null>, action: () => Promise<void>, failure: string) {
    setBusy(kind);
    onBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError({ text: errorText(e, failure), id: nextId() });
    } finally {
      setBusy(null);
      onBusy(false);
    }
  }

  const retry = () =>
    run(
      "retry",
      async () => {
        const { roleRemoval } = await retryBanRoles(member.id);
        // A resposta traz os cargos do banco, também com o bot desligado. Resposta vazia não apaga a lista que já havia.
        const fresh = rolesAfterRetry(roleRemoval.roles, roles);
        setStale(false);
        onBanUpdated({ ...ban, roles: fresh });
        onNotice({ kind: source === "ban" ? "ban" : "roles", view: roleRemoval, removedRoles: [], hadStoredRoles: false });
      },
      "Não foi possível tentar de novo",
    );

  const refresh = () =>
    run(
      "refresh",
      async () => {
        const before = JSON.stringify(roles);
        const fresh = await fetchBanState(member);
        if (fresh.state === "missing") throw new Error("Não deu para atualizar: a pessoa não apareceu na lista de banidos.");
        if (fresh.state === "unbanned") {
          // Desbanida por outra pessoa: a linha sai de banida e o diálogo diz isso, em vez de virar o formulário de banir.
          onNotice({ kind: "gone", view: null, removedRoles: [], hadStoredRoles: false });
          onUnbanned();
          return;
        }
        onBanUpdated(fresh.ban);
        setStale(JSON.stringify(fresh.ban.roles) === before);
      },
      "Não deu para atualizar agora.",
    );

  const unban = () =>
    run(
      "unban",
      async () => {
        const { removedRoles } = await unbanMember(member.id);
        onNotice({ kind: "unban", view: null, removedRoles, hadStoredRoles: roles.length > 0 });
        onUnbanned();
      },
      "Não foi possível desbanir esse membro",
    );

  const retryLabel = busy === "retry" ? "Tentando de novo…" : legacy ? "Tirar cargos no Discord" : "Tentar de novo";
  const retryButton = showRetry || legacy ? (
    <Button variant="outline" className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void retry()}>
      {busy === "retry" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {retryLabel}
    </Button>
  ) : null;
  const refreshButton = showRefresh ? (
    <Button variant="outline" className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void refresh()}>
      {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {busy === "refresh" ? "Atualizando…" : "Atualizar"}
    </Button>
  ) : null;

  const errorBlock = error && <ErrorMessage key={error.id} text={error.text} />;

  if (source === "ban") {
    // Resultado de banir: relatório só quando algo ficou de fora, e "Tentar de novo" ou "Atualizar" conforme o caso.
    return (
      <>
        {copy && (
          <Announce key={notice?.id} tone={copy.tone}>
            <DialogHeader className="text-left">
              <DialogTitle className={TITLE}>
                <ResultIcon tone={copy.tone} />
                <span className="min-w-0">{copy.title}</span>
              </DialogTitle>
              <DialogDescription>{copy.body}</DialogDescription>
            </DialogHeader>
          </Announce>
        )}
        {state !== "complete" && roles.length > 0 && <RoleReport roles={roles} />}
        {errorBlock}
        {/* Depois do resultado principal: "foi banido" fica em primeiro, a blacklist é o detalhe. */}
        {notice?.blacklist && <BlacklistReport view={notice.blacklist.view} publicText={notice.blacklist.publicText} />}
        <DialogFooter className={FOOTER}>
          {refreshButton}
          {retryButton}
          <Button variant="ghost" className={TARGET} onClick={onClose} disabled={busy !== null}>
            Fechar
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className={TITLE}>
          <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
          <span className="min-w-0">Desbanir {name}?</span>
        </DialogTitle>
        <DialogDescription>O acesso volta na hora: login, inscrição em evento e pedido de saque liberados de novo.</DialogDescription>
      </DialogHeader>

      <dl className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
        <div className="flex items-start gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">Motivo do banimento</dt>
            <dd className="break-words [overflow-wrap:anywhere]">{ban.reason}</dd>
          </div>
        </div>
        <div className="pl-6">
          <dt className="text-xs font-medium text-muted-foreground">Quando e por quem</dt>
          <dd className="num text-xs">
            {formatDateTime(ban.bannedAt)}
            {ban.byName ? ` · ${ban.byName}` : ""}
          </dd>
        </div>
      </dl>

      <section className="space-y-3" aria-labelledby={`${member.id}-cargos`}>
        <h3 id={`${member.id}-cargos`} className="text-sm font-semibold">
          Cargos no Discord
        </h3>
        {copy && (
          <Announce key={notice?.id ?? "lista"} tone={copy.tone}>
            <div className="space-y-1">
              <p className={`${TITLE} text-sm font-medium`}>
                <ResultIcon tone={copy.tone} />
                <span className="min-w-0">{copy.title}</span>
              </p>
              <p className="pl-6 text-sm text-muted-foreground">{copy.body}</p>
            </div>
          </Announce>
        )}
        {legacy && state === "unverified" ? (
          <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
            <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0">{UNVERIFIED_ROLES_TEXT}</span>
          </p>
        ) : state !== "unverified" ? (
          <RoleReport roles={roles} />
        ) : null}
        {(refreshButton || retryButton) && <div className="flex flex-wrap gap-2">{refreshButton}{retryButton}</div>}
      </section>

      {errorBlock}

      {splitRemoved(roles) > 0 && (
        <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span className="min-w-0">{UNBAN_ROLES_WARNING}</span>
        </p>
      )}

      <DialogFooter className={FOOTER}>
        <Button className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void unban()}>
          {busy === "unban" ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
          {busy === "unban" ? "Desbanindo…" : `Desbanir ${name}`}
        </Button>
        <Button variant="ghost" className={TARGET} data-initial-focus onClick={onClose} disabled={busy !== null}>
          Voltar
        </Button>
      </DialogFooter>
    </>
  );
}

const splitRemoved = (roles: readonly BanRoleView[]) => roles.filter((r) => r.status === "removed").length;

/** Campo do texto do mural (BL7). Só existe para quem gere a blacklist, e só então lê a situação do mural. */
function MuralField({ id, value, onChange, disabled }: { id: string; value: string; onChange: (text: string) => void; disabled: boolean }) {
  const muralStatus = useBlacklistMural();
  const mural = counterState(value.length, BLACKLIST_LIMITS.publicText);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Texto do mural (opcional)</Label>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={BLACKLIST_LIMITS.publicText}
        rows={2}
        disabled={disabled}
        placeholder="Vazio: a pessoa entra na blacklist sem texto no mural."
        aria-describedby={`${id}-help`}
      />
      <p id={`${id}-help`} className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span>{muralTextHint(muralStatus)}</span>
        <span className={`num shrink-0 ${mural.state === "over" ? "text-destructive" : ""}`}>{mural.text}</span>
      </p>
    </div>
  );
}

/**
 * O que o banimento fez com a blacklist (BL2). Diz o que entrou, o que ficou de fora e por quê. O mural ainda não
 * existe nesta versão: o texto é guardado, mas não se promete que já apareceu em canal nenhum.
 */
function BlacklistReport({ view, publicText }: { view: BanBlacklistView; publicText: string | null }) {
  const muralStatus = useBlacklistMural();
  const copy = banBlacklistCopy(view);
  return (
    <section aria-labelledby="ban-blacklist-title" className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
      <div className="flex items-start gap-2">
        {copy.tone === "success" ? <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
        <div className="min-w-0">
          <h3 id="ban-blacklist-title" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Blacklist
          </h3>
          <p className="font-semibold">{copy.title}</p>
          <p className="text-muted-foreground">{copy.body}</p>
        </div>
      </div>
      {view.leftOut.length > 0 && (
        <div className="space-y-1.5 pl-6">
          <p className="font-medium">Ficou de fora</p>
          <p className="text-xs text-muted-foreground">Cada item já estava em outra entrada da blacklist, ou a entrada já tinha outro texto do mural. Nada foi sobrescrito.</p>
          <ul className="list-inside list-disc text-xs break-words [overflow-wrap:anywhere]">
            {view.leftOut.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      {publicText && view.action !== "none" && (
        <p className="pl-6 text-xs text-muted-foreground">
          Texto do mural guardado: "{publicText}". {muralTextHint(muralStatus)}
        </p>
      )}
    </section>
  );
}

/** Depois de desbanir: o que saiu, para devolver à mão. Sem cargo guardado, o texto diz isso em vez de mostrar lista vazia. */
function UnbanDone({ member, notice, onClose }: { member: AdminMember; notice: Notice; onClose: () => void }) {
  const name = memberName(member);
  const text = unbanRolesText({ removedRoles: notice.removedRoles, hadStoredRoles: notice.hadStoredRoles });
  return (
    <>
      <Announce tone="success">
        <DialogHeader className="text-left">
          <DialogTitle className={TITLE}>
            <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
            <span className="min-w-0">{name} foi desbanido</span>
          </DialogTitle>
          <DialogDescription>Pode entrar no painel, se inscrever em evento e pedir saque de novo.</DialogDescription>
        </DialogHeader>
      </Announce>
      {notice.removedRoles.length > 0 && <RoleList title="Cargos que saíram no banimento" roles={notice.removedRoles} />}
      <p className="text-sm text-muted-foreground">{text}</p>
      <DialogFooter className={FOOTER}>
        <Button variant="ghost" className={TARGET} onClick={onClose}>
          Fechar
        </Button>
      </DialogFooter>
    </>
  );
}

/** Desbanida por outra pessoa enquanto o diálogo estava aberto. A linha já saiu de banida. */
function GoneDone({ onClose }: { member: AdminMember; onClose: () => void }) {
  return (
    <>
      <Announce tone="neutral">
        <DialogHeader className="text-left">
          <DialogTitle className={TITLE}>
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0">Esta pessoa já foi desbanida.</span>
          </DialogTitle>
          <DialogDescription>A lista foi atualizada. Ela já não aparece como banida.</DialogDescription>
        </DialogHeader>
      </Announce>
      <DialogFooter className={FOOTER}>
        <Button variant="ghost" className={TARGET} onClick={onClose}>
          Fechar
        </Button>
      </DialogFooter>
    </>
  );
}

function ResultIcon({ tone }: { tone: BanOutcomeCopy["tone"] }) {
  const cls = "mt-0.5 size-5 shrink-0";
  if (tone === "success") return <CircleCheck className={`${cls} text-success`} aria-hidden />;
  if (tone === "warning") return <TriangleAlert className={`${cls} text-warning`} aria-hidden />;
  return <Clock className={`${cls} text-muted-foreground`} aria-hidden />;
}

/** Só rola (e só então recebe foco de teclado) quando a lista não cabe na altura máxima. */
function useOverflows(ref: RefObject<HTMLUListElement | null>, roles: readonly BanRoleView[]): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // O ResizeObserver chama a checagem de forma assíncrona, logo ao observar: não há setState síncrono no efeito.
    const observer = new ResizeObserver(() => setOverflows(el.scrollHeight > el.clientHeight + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, roles]);
  return overflows;
}

/**
 * Relatório de cargos do banido: resumo em texto e a lista com status. Ícone com texto acessível, nunca só cor.
 * Quem não saiu e quem falta vêm primeiro. A lista rola dentro do diálogo: 15 cargos não empurram a tela.
 */
function RoleReport({ roles }: { roles: BanRoleView[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const overflows = useOverflows(ref, roles);
  const ordered = [...roles.filter((r) => r.status === "not_removed"), ...roles.filter((r) => r.status === "removed")];
  return (
    <div className="space-y-2">
      <p className="num text-xs text-muted-foreground">{banRoleSummary(roles)}</p>
      <ul ref={ref} aria-label="Cargos do banido" tabIndex={overflows ? 0 : undefined} className={`relative max-h-56 divide-y overflow-y-auto rounded-md border text-sm ${overflows ? LIST_MORE : ""}`}>
        {ordered.map((role) => {
          const pending = role.status === "not_removed" && role.reason === BAN_ROLE_PENDING_REASON;
          const kept = role.status === "not_removed" && !pending;
          return (
            <li key={role.roleId} className="flex min-w-0 items-start gap-2 px-3 py-2">
              {kept ? (
                <>
                  <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                  <span className="sr-only">Não saiu</span>
                </>
              ) : pending ? (
                <>
                  <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">Pendente</span>
                </>
              ) : (
                <>
                  <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                  <span className="sr-only">Tirado</span>
                </>
              )}
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words [overflow-wrap:anywhere]">{role.name}</p>
                {kept && <p className="text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">{role.reason ?? "motivo não informado"}</p>}
                {pending && <p className="text-xs text-muted-foreground">Ainda não tentado</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Lista simples de cargos (depois de desbanir). Mesma rolagem condicional do relatório. */
function RoleList({ title, roles }: { title: string; roles: BanRoleView[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const overflows = useOverflows(ref, roles);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{title}</p>
      <ul ref={ref} aria-label={title} tabIndex={overflows ? 0 : undefined} className={`relative max-h-56 divide-y overflow-y-auto rounded-md border text-sm ${overflows ? LIST_MORE : ""}`}>
        {roles.map((role) => (
          <li key={role.roleId} className="flex min-w-0 items-start gap-2 px-3 py-2">
            <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            <span className="sr-only">Tirado</span>
            <span className="min-w-0 font-medium break-words [overflow-wrap:anywhere]">{role.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Lista de consequências: ícone + cor, nunca só cor, e nunca um parágrafo corrido que ninguém lê. */
function Consequences({ tone, title, items }: { tone: "destructive" | "muted"; title: string; items: readonly string[] }) {
  const bad = tone === "destructive";
  return (
    <div className={bad ? "rounded-lg border border-destructive/40 bg-destructive/10 p-3" : "rounded-lg border bg-muted/40 p-3"}>
      <p className="mb-2 text-xs font-semibold tracking-wide uppercase">{title}</p>
      <ul className="space-y-1.5 text-sm">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-2">
            {bad ? <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /> : <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
