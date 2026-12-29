import { Inject, Injectable, Logger } from "@nestjs/common";
import { importDiscordMember, setAlbionCheck, type AlbionCheck, type DbHandle } from "@albion-hub/db";
import { officialNick, type AlbionLookupResult } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { DISCORD_GUILD_MEMBERS_GATEWAY, type DiscordGuildMembersGateway } from "../bot/discord-guild-members.gateway.js";
import type { AlbionPlayerLookup } from "../domain/albion-lookup.js";
import { emptyImportSummary, planMemberImport, type MemberImportSummary } from "../domain/member-import.js";
import { DISCORD_MEMBER_ROLE_ID } from "../bot/discord-member-sync.service.js";
import type { ChannelPort } from "../bot/channel-port.js";
import { configMissingError } from "../domain/discord-errors.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";

/**
 * Importa para o painel os membros que já estão regularizados no Discord (TASK-042).
 *
 * Serviço único: `/importar-membros` (e, quando a TASK-043 precisar, um endpoint de admin) só chamam `import()`.
 * Uma transação por membro (repo do db), então apelido ruim de um não derruba os outros. Idempotente: rodar de novo
 * não duplica conta e nunca sobrescreve nick já aprovado no painel (AC#4).
 *
 * Albion (AC#7): uma consulta por nick **único**, feita uma vez e reaproveitada: a grafia oficial (TASK-118, item 4)
 * sai dela, e a conferência gravada também. `unavailable` e `disabled` não são conflito: o import continua e a staff
 * revê depois pelo `albion_checked_at`.
 */
@Injectable()
export class DiscordMemberImportService {
  private readonly logger = new Logger("DiscordMemberImport");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_MEMBERS_GATEWAY) private readonly members: DiscordGuildMembersGateway,
    @Inject(ALBION_PLAYER_LOOKUP) private readonly albion: AlbionPlayerLookup,
    @Inject(DISCORD_MEMBER_ROLE_ID) private readonly memberRolePort: ChannelPort,
  ) {}

  async import(): Promise<MemberImportSummary> {
    const memberRoleId = this.memberRolePort();
    if (!memberRoleId) throw configMissingError("O cargo Membro");
    const summary = emptyImportSummary();
    const guildMembers = await this.members.listMembers();
    /** nick (sem caixa) → usuários importados com ele: a conferência é gravada uma vez por nick. */
    const byNick = new Map<string, { nick: string; userIds: string[] }>();
    /** Consultas desta importação, por nick sem caixa (null = a consulta lançou). */
    const consulted = new Map<string, AlbionLookupResult | null>();

    for (const member of guildMembers) {
      const plan = planMemberImport(member, memberRoleId);
      if (plan.kind === "skip") {
        summary.skipped++;
        continue;
      }
      if (plan.kind === "conflict") {
        summary.conflicts.push(`\`${member.nickname ?? member.username}\` — ${plan.reason}`);
        continue;
      }
      try {
        // Grafia do jogo quando a consulta confirma o nick (TASK-118, item 4). Sem confirmação, o nick do Discord.
        const nick = officialNick(plan.nick, (await this.consultOnce(plan.nick, consulted)) ?? { status: "disabled" });
        const result = await importDiscordMember(this.handle.db, {
          profile: { discordId: member.discordId, discordUsername: member.username, displayName: member.globalName, avatar: member.avatar },
          guildTag: plan.guildTag,
          nick,
        });
        if (result.created) summary.created++;
        else if (result.nickApplied || result.roleGranted || result.guildTagChanged) summary.updated++;
        else summary.skipped++;
        const key = (result.keptNick ?? nick).toLowerCase();
        const entry = byNick.get(key) ?? { nick: result.keptNick ?? nick, userIds: [] };
        entry.userIds.push(result.userId);
        byNick.set(key, entry);
      } catch (error) {
        // Falha de banco em um membro não derruba a importação: entra como conflito para o admin reexecutar.
        this.logger.error(`Import do membro ${member.discordId} falhou: ${String(error)}`);
        summary.conflicts.push(`\`${member.nickname ?? member.username}\` — erro ao gravar, tente importar de novo`);
      }
    }

    await this.checkAlbion(byNick, consulted, summary);
    return summary;
  }

  /** Consulta um nick uma vez por importação. Sem prazo: o import espera o Albion como antes. null = a consulta lançou. */
  private async consultOnce(nick: string, consulted: Map<string, AlbionLookupResult | null>): Promise<AlbionLookupResult | null> {
    const key = nick.toLowerCase();
    if (consulted.has(key)) return consulted.get(key) ?? null;
    let result: AlbionLookupResult | null;
    try {
      result = await this.albion.lookup(nick);
    } catch (error) {
      this.logger.warn(`Consulta Albion de ${nick} falhou: ${String(error)}`);
      result = null;
    }
    consulted.set(key, result);
    return result;
  }

  /** Grava a conferência de cada nick único. Nunca lança: a consulta é ajuda, não requisito. */
  private async checkAlbion(byNick: Map<string, { nick: string; userIds: string[] }>, consulted: Map<string, AlbionLookupResult | null>, summary: MemberImportSummary): Promise<void> {
    for (const { nick, userIds } of byNick.values()) {
      const result = await this.consultOnce(nick, consulted);
      if (!result) {
        summary.albion.unavailable += userIds.length;
        continue;
      }
      if (result.status === "disabled") {
        summary.albion.disabled += userIds.length;
        continue;
      }
      if (result.status === "found") summary.albion.found += userIds.length;
      else if (result.status === "not_found") summary.albion.notFound += userIds.length;
      else summary.albion.unavailable += userIds.length;

      const check: AlbionCheck =
        result.status === "found"
          ? { status: "found", playerId: result.playerId, guildName: result.guildName, checkedAt: new Date(result.checkedAt) }
          : { status: result.status, checkedAt: new Date(result.checkedAt) };
      for (const userId of userIds) {
        try {
          await setAlbionCheck(this.handle.db, userId, check);
        } catch (error) {
          this.logger.warn(`Não consegui gravar a conferência Albion de ${nick}: ${String(error)}`);
        }
      }
    }
  }
}
