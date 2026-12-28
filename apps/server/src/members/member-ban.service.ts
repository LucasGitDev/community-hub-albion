import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import {
  addUserNote,
  banUser,
  findDiscordIdByUserId,
  getBanStatus,
  isBanTargetProtected,
  listBanRolesOfEpisode,
  unbanUser,
  type BanUserResult,
  type DbHandle,
  type UnbanUserResult,
} from "@albion-hub/db";
import type { BanBlacklistView, BanRoleRemovalView, BanRoleView } from "@albion-hub/shared";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { BanRoleRemovalService, toBanRoleView } from "./ban-role-removal.service.js";
import { MEMBER_ACCESS_HOOK, type MemberAccessHook } from "./member-access.hook.js";

/**
 * Banimento de jogador (TASK-050). Um serviço só, como manda o CLAUDE.md: painel, e no futuro qualquer
 * comando do bot, chamam daqui — as recusas não podem viver em um controller.
 *
 * Ordem de propósito: o banco primeiro (marca a conta e apaga as sessões na mesma transação), o Discord
 * depois. O Discord é melhor-esforço e nunca derruba o banimento (TASK-113): a remoção de cargos roda em
 * `BanRoleRemovalService`, que guarda cada cargo antes de tirá-lo e devolve o desfecho para a resposta.
 *
 * O que este serviço **não** faz, por decisão: expulsar ou banir do servidor do Discord (isso continua
 * sendo feito no Discord, à mão) e mexer no ledger — nenhum estorno, nenhum lançamento (Q24/Q25).
 */
@Injectable()
export class MemberBanService {
  private readonly logger = new Logger("MemberBan");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    private readonly roles: BanRoleRemovalService,
    private readonly blacklist: BlacklistService,
    @Optional() @Inject(MEMBER_ACCESS_HOOK) private readonly access: MemberAccessHook | null = null,
  ) {}

  /**
   * Bane e tenta tirar os cargos no Discord. Duas linhas na timeline (TASK-113, ajuste 1): `account.banned` sai logo
   * depois do commit, sem esperar o Discord, porque quem baniu não pode depender de uma queda ou espera longa;
   * `account.ban_roles_removed` sai quando a passada termina, com quem saiu e quem não saiu e por quê.
   * A resposta espera no máximo o prazo do `BanRoleRemovalService`.
   */
  async ban(userId: string, actorId: string, reason: string, publicText: string | null = null): Promise<BanOutcome> {
    const result = await banUser(this.handle.db, { userId, actorId, reason, publicText });
    if (!result.ok) return result;
    this.notifyAccess(userId);

    await this.noteAfterCommit(userId, () => addUserNote(this.handle.db, { userId, authorId: actorId, kind: "system", body: `Banido. Motivo: ${reason}` }));
    this.logger.warn(`Usuário ${userId} banido por ${actorId}; ${result.sessionsRevoked} sessão(ões) revogada(s).`);
    await this.publish("account.banned", "Banido", userId, actorId, [
      { name: "Motivo", value: reason },
      { name: "Sessões revogadas", value: String(result.sessionsRevoked) },
    ]);
    // Blacklist (BL2): uma linha na timeline dizendo se criou ou completou, depois do commit.
    await this.blacklist.announceBan(actorId, userId, result.blacklist);
    const run = this.roles.run({ userId, discordId: result.discordId, bannedAt: result.bannedAt }, (view) =>
      this.publish("account.ban_roles_removed", "Cargos tirados no banimento", userId, actorId, roleDetails(view)),
    );
    return { ok: true, bannedAt: result.bannedAt, roleRemoval: await run.view, blacklist: result.blacklist };
  }

  /**
   * Desbanir devolve o acesso, **não** os cargos (BL3). Os que saíram no banimento voltam na resposta, para a
   * tela listar e alguém devolver conscientemente.
   */
  async unban(userId: string, actorId: string): Promise<UnbanOutcome> {
    const before = await getBanStatus(this.handle.db, userId);
    const result = await unbanUser(this.handle.db, userId, actorId);
    if (!result.ok) return result;
    this.notifyAccess(userId);

    await this.blacklist.announceUnban(actorId, userId, result.removedBlacklistEntries);
    const removedRoles = before ? await this.removedRolesOf(userId, before.bannedAt) : [];
    await this.publish("account.unbanned", "Desbanido", userId, actorId, before ? [{ name: "Motivo do banimento", value: before.banReason }] : []);
    await this.noteAfterCommit(userId, () =>
      addUserNote(this.handle.db, {
        userId,
        authorId: actorId,
        kind: "system",
        body: before ? `Desbanido. O banimento era por: ${before.banReason}` : "Desbanido.",
      }),
    );
    this.logger.warn(`Usuário ${userId} desbanido por ${actorId}.`);
    // O cargo Membro volta na próxima aprovação de nick, não aqui: quem foi banido pode ter perdido o nick
    // no meio do caminho, e devolver cargo às cegas é dar acesso que ninguém conferiu.
    return { ok: true, discordId: result.discordId, removedRoles };
  }

  /**
   * Tenta de novo tirar os cargos de um banido (TASK-113, item 4). Mesma permissão de banir e a mesma
   * hierarquia: staff não mexe em staff nem admin. Duas chamadas juntas acompanham a mesma passada.
   */
  async retryRoles(userId: string, actorId: string): Promise<RetryRolesOutcome> {
    const status = await getBanStatus(this.handle.db, userId);
    if (!status) return { ok: false, reason: "not_banned" };
    if (await isBanTargetProtected(this.handle.db, actorId, userId)) return { ok: false, reason: "protected_target" };
    const discordId = await findDiscordIdByUserId(this.handle.db, userId);
    if (!discordId) return { ok: false, reason: "not_found" };
    const run = this.roles.run({ userId, discordId, bannedAt: status.bannedAt }, (view) =>
      this.publish("account.ban_roles_retried", "Cargos do banido tentados de novo", userId, actorId, roleDetails(view)),
    );
    return { ok: true, roleRemoval: await run.view };
  }

  /**
   * Gancho de acesso (TASK-111), depois do commit e sem esperar: quem está numa call fechada perde ou recupera a
   * liberação conforme o banimento, e a resposta de banir ou desbanir não pode depender disso. Erro vira log.
   */
  private notifyAccess(userId: string): void {
    if (!this.access) return;
    const access = this.access;
    Promise.resolve()
      .then(() => access.accessChanged(userId))
      .catch((error: unknown) => this.logger.error(`Gancho de acesso do usuário ${userId} falhou; o banimento segue valendo: ${String(error)}`));
  }

  /**
   * Nota de histórico é gravada **depois** do commit: se ela falhar, o banimento (ou desbanimento) já vale e a
   * resposta não pode virar 500. Falha vira log de erro; a linha da timeline e a passada seguem.
   */
  private async noteAfterCommit(userId: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.logger.error(`Falha na nota de histórico do usuário ${userId}; o banimento segue valendo: ${String(error)}`);
    }
  }

  /** Cargos que saíram no banimento que acaba de ser desfeito. Leitura falha vira lista vazia, nunca 500. */
  private async removedRolesOf(userId: string, bannedAt: Date): Promise<BanRoleView[]> {
    try {
      return (await listBanRolesOfEpisode(this.handle.db, { userId, bannedAt })).filter((r) => r.status === "removed").map(toBanRoleView);
    } catch (error) {
      this.logger.error(`Lista de cargos removidos do usuário ${userId} indisponível após desbanir: ${String(error)}`);
      return [];
    }
  }

  private publish(
    action: "account.banned" | "account.unbanned" | "account.ban_roles_removed" | "account.ban_roles_retried",
    verb: string,
    userId: string,
    actorId: string,
    details: { name: string; value: string }[],
  ): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId, userId]);
      const target = people.target(userId);
      return { action, summary: `${verb}: ${target.name}`, actor: people.actor(actorId), target, details };
    });
  }
}

export type BanFailure = Extract<BanUserResult, { ok: false }>["reason"];
export type BanOutcome = { ok: false; reason: BanFailure } | { ok: true; bannedAt: Date; roleRemoval: BanRoleRemovalView; blacklist: BanBlacklistView };
export type UnbanOutcome = Exclude<UnbanUserResult, { ok: true }> | { ok: true; discordId: string; removedRoles: BanRoleView[] };
export type RetryRolesOutcome = { ok: false; reason: "not_found" | "not_banned" | "protected_target" } | { ok: true; roleRemoval: BanRoleRemovalView };

/**
 * O que a timeline mostra dos cargos (TASK-113, item 8): quem saiu, quem não saiu e por quê. Sem desfecho
 * completo (bot desligado, Discord fora), o registro diz só isso, em vez de fingir que ninguém tinha cargo.
 */
export function roleDetails(view: BanRoleRemovalView): { name: string; value: string }[] {
  if (view.roles.length === 0) return [{ name: "Cargos", value: view.message }];
  const removed = view.roles.filter((r) => r.status === "removed").map((r) => r.name);
  const kept = view.roles.filter((r) => r.status === "not_removed");
  const details = [{ name: "Cargos removidos", value: removed.length > 0 ? removed.join(", ") : "nenhum" }];
  if (kept.length > 0) details.push({ name: "Cargos que não saíram", value: kept.map((r) => `${r.name} (${r.reason ?? "sem motivo"})`).join("; ") });
  if (view.outcome !== "completed") details.push({ name: "Discord", value: view.message });
  return details;
}
