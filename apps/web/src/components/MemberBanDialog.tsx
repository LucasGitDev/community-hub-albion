import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CircleCheck, Clock, Loader2, RefreshCw, ShieldCheck, TriangleAlert, Ban, Check, X } from "lucide-react";
import { BAN_EFFECTS, BAN_NON_EFFECTS, BAN_REASON_MAX_LENGTH, validateBanReason, type BanRoleRemovalView, type BanRoleView } from "@albion-hub/shared";
import { banMember, fetchBanOf, retryBanRoles, unbanMember, type AdminMember } from "@/api/members";
import { errorText } from "@/api/http";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  banOutcomeCopy,
  banRoleReportState,
  banRoleSummary,
  keptReasonText,
  splitBanRoles,
  UNBAN_ROLES_WARNING,
  UNVERIFIED_ROLES_TEXT,
  unbanRolesText,
  type BanOutcomeCopy,
} from "@/lib/ban-roles";
import { formatDateTime } from "@/lib/format";

/**
 * Banir e desbanir jogador (TASK-050), com o resultado da remoção de cargos no Discord (TASK-113).
 *
 * Banir é destrutivo e mal compreendido: a janela de banir explica o que acontece e o que **não** acontece.
 * Depois de gravar, o diálogo **não fecha em silêncio**: mostra o que aconteceu com os cargos. O banimento já
 * vale em todos os casos, e o texto diz isso. Tudo saiu: resumo curto e só "Fechar". Algo não saiu: o motivo de
 * cada um e "Tentar de novo". Passada ainda rodando: "Atualizar".
 *
 * O resultado (`notice`) fica no diálogo e não na lista: a linha do membro muda para "banido" logo após banir, e
 * sem essa memória o diálogo trocaria de tela e apagaria a resposta que a staff precisa ler.
 *
 * A confirmação de banir continua sendo o próprio motivo digitado: sem motivo válido o botão não liga.
 */

type Ban = NonNullable<AdminMember["ban"]>;

/** Resposta mais recente de uma ação no diálogo. `id` muda a cada resposta: o bloco de resultado remonta e recebe o foco. */
interface Notice {
  memberId: string;
  id: number;
  kind: "ban" | "roles" | "unban";
  view: BanRoleRemovalView | null;
  removedRoles: BanRoleView[];
  hadStoredRoles: boolean;
}
type NoticeInput = Omit<Notice, "memberId" | "id">;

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
  const seq = useRef(0);
  // Guarda o membro da última vez que o diálogo esteve aberto: ao fechar, `member` já é null e o foco precisa de um alvo.
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (member) lastId.current = member.id;
  }, [member]);

  const close = () => {
    setNotice(null);
    onClose();
  };
  const current = member && notice?.memberId === member.id ? notice : null;
  const publish = (input: NoticeInput) => {
    if (!member) return;
    seq.current += 1;
    setNotice({ ...input, memberId: member.id, id: seq.current });
  };

  return (
    <Dialog open={member !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        showCloseButton={false}
        // Volta ao "Ações" da linha. O item de menu que abriu o diálogo já saiu do DOM, então o foco nativo se perderia.
        onCloseAutoFocus={(e) => {
          const id = lastId.current;
          if (!id) return;
          e.preventDefault();
          document.querySelector<HTMLElement>(`[data-member-actions="${id}"]`)?.focus();
        }}
      >
        {member &&
          (current?.kind === "unban" ? (
            <UnbanDone key={`${member.id}-${current.id}`} member={member} notice={current} onClose={close} />
          ) : member.ban ? (
            <BannedBody key={member.id} member={member} ban={member.ban} notice={current} onNotice={publish} onBanUpdated={onBanUpdated} onUnbanned={onUnbanned} onClose={close} />
          ) : (
            <BanForm key={member.id} member={member} onClose={close} onBanned={(ban, view) => {
              publish({ kind: "ban", view, removedRoles: [], hadStoredRoles: false });
              onBanUpdated(ban);
            }} />
          ))}
      </DialogContent>
    </Dialog>
  );
}

const memberName = (member: AdminMember) => member.gameNick || member.displayName || member.discordUsername;

/** Bloco de resultado: ganha o foco ao aparecer, e o leitor de tela anuncia (`status`, ou `alert` quando algo não saiu). */
function Announce({ tone, children }: { tone: "success" | "warning" | "pending" | "info"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div ref={ref} tabIndex={-1} role={tone === "warning" ? "alert" : "status"} className="space-y-4 outline-none">
      {children}
    </div>
  );
}

const TARGET = "min-h-11 sm:min-h-9";

function BanForm({ member, onClose, onBanned }: { member: AdminMember; onClose: () => void; onBanned: (ban: Ban, view: BanRoleRemovalView) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const name = memberName(member);
  const check = validateBanReason(reason);
  // Só reclama depois que a pessoa começou a escrever: erro em campo vazio recém-aberto é ruído.
  const fieldError = reason.trim() && !check.ok ? check.error : null;

  async function submit() {
    if (!check.ok) return;
    setBusy(true);
    setError(null);
    try {
      const { ban, roleRemoval } = await banMember(member.id, check.reason);
      onBanned({ bannedAt: ban.bannedAt, reason: ban.banReason, byName: ban.bannedByName, roles: roleRemoval.roles }, roleRemoval);
    } catch (e) {
      // O banimento só falha aqui se o banco recusou: nada foi gravado, então o formulário continua preenchido.
      setError(errorText(e, "Não foi possível banir esse membro"));
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Ban className="size-5 shrink-0 text-destructive" aria-hidden />
          Banir {name}?
        </DialogTitle>
        <DialogDescription>
          A conta continua na lista, marcada como banida, com o motivo, quem baniu e quando. Dá para desbanir depois.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-3 sm:grid-cols-2">
        <Consequences tone="destructive" title="O que acontece" items={BAN_EFFECTS} />
        <Consequences tone="muted" title="O que não acontece" items={BAN_NON_EFFECTS} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={reasonId}>Motivo do banimento</Label>
        <Textarea
          id={reasonId}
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
          {fieldError ?? "Obrigatório. Fica no histórico do membro e é o que a staff vai ler daqui a três meses."}
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button variant="ghost" className={TARGET} onClick={onClose} disabled={busy}>
          Voltar
        </Button>
        <Button variant="destructive" className={`press ${TARGET}`} disabled={busy || !check.ok} onClick={() => void submit()}>
          {busy ? <Loader2 className="animate-spin" /> : <Ban />}
          {busy ? "Banindo…" : `Banir ${name}`}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Banido: o resultado de banir (ou de tentar de novo) quando há `notice`, e a gestão do banido quando não há.
 * Os dois compartilham o relatório de cargos e os botões de nova tentativa e atualização.
 */
function BannedBody({
  member,
  ban,
  notice,
  onNotice,
  onBanUpdated,
  onUnbanned,
  onClose,
}: {
  member: AdminMember;
  ban: Ban;
  notice: Notice | null;
  onNotice: (input: NoticeInput) => void;
  onBanUpdated: (ban: AdminMember["ban"]) => void;
  onUnbanned: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<"retry" | "refresh" | "unban" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = memberName(member);
  const roles = ban.roles;
  const state = banRoleReportState(roles);
  const justBanned = notice?.kind === "ban";
  const copy: BanOutcomeCopy | null = notice?.kind === "ban" || notice?.kind === "roles" ? banOutcomeCopy({ name, mode: justBanned ? "ban" : "retry", roles, outcome: notice.view?.outcome ?? null, message: notice.view?.message }) : null;
  // Sem resposta nova (tela aberta pela lista), o que aparece é o estado do relatório, não um desfecho antigo.
  const showRetry = copy ? copy.retry : state === "partial";
  const showRefresh = copy ? copy.refresh : state === "in_progress";

  async function refresh() {
    setBusy("refresh");
    setError(null);
    try {
      const fresh = await fetchBanOf(member);
      if (fresh) onBanUpdated(fresh.ban);
    } catch (e) {
      setError(errorText(e, "Não foi possível atualizar agora"));
    } finally {
      setBusy(null);
    }
  }

  async function retry() {
    setBusy("retry");
    setError(null);
    try {
      const { roleRemoval } = await retryBanRoles(member.id);
      // A resposta da nova tentativa pode vir sem a lista quando o bot está desligado; a lista guardada é a verdade.
      const fresh = await fetchBanOf(member);
      if (fresh) onBanUpdated(fresh.ban);
      onNotice({ kind: justBanned ? "ban" : "roles", view: roleRemoval, removedRoles: [], hadStoredRoles: false });
    } catch (e) {
      // Recusa da API (403 de staff sobre staff ou admin, por exemplo) chega aqui com a frase em português.
      setError(errorText(e, "Não foi possível tentar de novo"));
    } finally {
      setBusy(null);
    }
  }

  async function unban() {
    setBusy("unban");
    setError(null);
    try {
      const { removedRoles } = await unbanMember(member.id);
      onNotice({ kind: "unban", view: null, removedRoles, hadStoredRoles: roles.length > 0 });
      onUnbanned();
    } catch (e) {
      setError(errorText(e, "Não foi possível desbanir esse membro"));
      setBusy(null);
    }
  }

  // "Tirar cargos no Discord" é só para banido antigo, sem resultado nenhum na tela. Depois de banir (ou tentar de novo), é "Tentar de novo".
  const legacy = state === "unverified" && notice === null;
  const retryLabel = busy === "retry" ? "Tentando de novo…" : legacy ? "Tirar cargos no Discord" : "Tentar de novo";
  const retryButton = (
    <Button variant={legacy ? "outline" : "destructive"} className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void retry()}>
      {busy === "retry" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {retryLabel}
    </Button>
  );
  const refreshButton = (
    <Button variant="outline" className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void refresh()}>
      {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {busy === "refresh" ? "Atualizando…" : "Atualizar"}
    </Button>
  );

  const reasonBlock = (
    <dl className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">Motivo do banimento</dt>
          <dd className="break-words">{ban.reason}</dd>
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
  );

  const errorBlock = error && (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
      {error}
    </p>
  );

  if (justBanned) {
    const tone = copy?.tone ?? "success";
    return (
      <>
        <Announce key={notice?.id} tone={tone}>
          <DialogHeader>
            <DialogTitle className="flex items-start gap-2">
              <StatusIcon tone={tone} />
              <span className="min-w-0 break-words">{copy?.title ?? `${name} foi banido`}</span>
            </DialogTitle>
            <DialogDescription>{copy?.body ?? "O banimento já vale."}</DialogDescription>
          </DialogHeader>
          {state !== "complete" && roles.length > 0 && <RoleReport roles={roles} />}
        </Announce>
        {errorBlock}
        <DialogFooter>
          {copy?.refresh && refreshButton}
          {copy?.retry && retryButton}
          <Button variant="outline" className={TARGET} onClick={onClose} disabled={busy !== null}>
            Fechar
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5 shrink-0" aria-hidden />
          Desbanir {name}?
        </DialogTitle>
        <DialogDescription>O acesso volta na hora: login, inscrição em evento e pedido de saque liberados de novo.</DialogDescription>
      </DialogHeader>

      {reasonBlock}

      <section className="space-y-3" aria-labelledby={`${member.id}-cargos`}>
        <h3 id={`${member.id}-cargos`} className="text-sm font-semibold">
          Cargos no Discord
        </h3>
        {copy && (
          <Announce key={notice?.id} tone={copy.tone}>
            <div className="space-y-1">
              <p className="flex items-start gap-2 text-sm font-medium">
                <StatusIcon tone={copy.tone} />
                <span className="min-w-0 break-words">{copy.title}</span>
              </p>
              <p className="pl-6 text-sm text-muted-foreground">{copy.body}</p>
            </div>
          </Announce>
        )}
        {state === "unverified" ? (
          <div className="space-y-3 rounded-lg border bg-muted/40 p-3">
            <p className="flex items-start gap-2 text-sm">
              <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">{UNVERIFIED_ROLES_TEXT}</span>
            </p>
            {retryButton}
          </div>
        ) : (
          <>
            <RoleReport roles={roles} />
            {(showRetry || showRefresh) && <div className="flex flex-wrap gap-2">{showRefresh && refreshButton}{showRetry && retryButton}</div>}
          </>
        )}
      </section>

      {errorBlock}

      <div className="space-y-3">
        <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span className="min-w-0">{UNBAN_ROLES_WARNING}</span>
        </p>
      </div>

      <DialogFooter>
        <Button variant="ghost" className={TARGET} onClick={onClose} disabled={busy !== null}>
          Voltar
        </Button>
        <Button className={`press ${TARGET}`} disabled={busy !== null} onClick={() => void unban()}>
          {busy === "unban" ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
          {busy === "unban" ? "Desbanindo…" : `Desbanir ${name}`}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Depois de desbanir: o que saiu, para devolver à mão. Sem cargo guardado, o texto diz isso em vez de mostrar lista vazia. */
function UnbanDone({ member, notice, onClose }: { member: AdminMember; notice: Notice; onClose: () => void }) {
  const name = memberName(member);
  const text = unbanRolesText({ removedRoles: notice.removedRoles, hadStoredRoles: notice.hadStoredRoles });
  return (
    <>
      <Announce tone="success">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 shrink-0" aria-hidden />
            {name} foi desbanido
          </DialogTitle>
          <DialogDescription>Pode entrar no painel, se inscrever em evento e pedir saque de novo.</DialogDescription>
        </DialogHeader>
        {notice.removedRoles.length > 0 && <RoleList title="Cargos que saíram no banimento" roles={notice.removedRoles} />}
        {text && <p className="text-sm text-muted-foreground">{text}</p>}
      </Announce>
      <DialogFooter>
        <Button variant="outline" className={TARGET} onClick={onClose}>
          Fechar
        </Button>
      </DialogFooter>
    </>
  );
}

function StatusIcon({ tone }: { tone: "success" | "warning" | "pending" | "info" }) {
  if (tone === "success") return <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />;
  if (tone === "warning") return <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />;
  return <Clock className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />;
}

/**
 * Relatório de cargos do banido: resumo em texto, e a lista com status escrito (nunca só cor). Quem não saiu e quem
 * falta vêm primeiro; o que já saiu desce. A lista rola dentro do diálogo: 15 cargos não empurram a tela.
 */
function RoleReport({ roles }: { roles: BanRoleView[] }) {
  const { removed, kept, pending } = splitBanRoles(roles);
  const ordered = [...kept, ...pending, ...removed];
  return (
    <div className="space-y-2">
      <p className="num text-xs text-muted-foreground">{banRoleSummary(roles)}</p>
      <ul aria-label="Cargos do banido" tabIndex={0} className="max-h-56 divide-y overflow-y-auto rounded-md border text-sm">
        {ordered.map((role) => {
          const isPending = role.status === "not_removed" && !kept.includes(role);
          const isKept = kept.includes(role);
          return (
            <li key={role.roleId} className="flex min-w-0 items-start gap-2 px-3 py-2">
              {isKept ? (
                <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              ) : isPending ? (
                <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              )}
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium">{role.name}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {isKept ? `Não saiu: ${keptReasonText(role)}` : isPending ? "Ainda não tentado" : "Tirado"}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Lista simples de cargos (depois de desbanir). Mesma rolagem do relatório. */
function RoleList({ title, roles }: { title: string; roles: BanRoleView[] }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{title}</p>
      <ul aria-label={title} tabIndex={0} className="max-h-56 divide-y overflow-y-auto rounded-md border text-sm">
        {roles.map((role) => (
          <li key={role.roleId} className="flex min-w-0 items-start gap-2 px-3 py-2">
            <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            <span className="min-w-0 break-words font-medium">{role.name}</span>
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
