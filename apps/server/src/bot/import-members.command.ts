import { Inject, Injectable, Logger } from "@nestjs/common";
import type { DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { Context, SlashCommand } from "necord";
import { BOT_BANNED_REPLY, loadBotActor } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { buildImportSummaryReply, IMPORT_MEMBERS_COMMAND, IMPORT_MEMBERS_REPLIES, isMissingMembersIntent } from "../domain/member-import.js";
import { isConfiguredGuild } from "../domain/register-nick.js";
import { DiscordMemberImportService } from "../members/discord-member-import.service.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";

/** Subconjunto de ChatInputCommandInteraction usado aqui (os testes simulam). */
export interface ImportMembersInteraction {
  guildId: string | null;
  user: { id: string };
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
}

/**
 * `/importar-membros` (TASK-042, AC#1): traz para o painel quem já tem cargo Membro e apelido no servidor.
 *
 * Segurança: **quem** chamou vem de `interaction.user.id` → usuário do painel → papéis → CASL. Só quem pode
 * `manage all` (admin, Q13) importa; qualquer outro recebe recusa efêmera e o serviço nem é chamado.
 * O comando não aplica regra nenhuma: delega ao DiscordMemberImportService, o mesmo caminho de um futuro
 * gatilho pelo painel.
 */
@Injectable()
export class ImportMembersCommand {
  private readonly logger = new Logger("ImportMembersCommand");

  constructor(
    private readonly importer: DiscordMemberImportService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  @SlashCommand({ name: IMPORT_MEMBERS_COMMAND.name, description: IMPORT_MEMBERS_COMMAND.description })
  async onImport(@Context() [interaction]: [ImportMembersInteraction]): Promise<void> {
    if (!isConfiguredGuild(interaction.guildId, this.guildId)) {
      await this.respond(interaction, IMPORT_MEMBERS_REPLIES.wrongGuild, false);
      return;
    }
    let deferred = false;
    try {
      // TASK-112: banido recusa mesmo com o papel admin ainda gravado; só `manage all` de conta ativa passa.
      const actor = await loadBotActor(this.handle.db, { discordId: interaction.user.id });
      if (actor.status === "banned") {
        await this.respond(interaction, BOT_BANNED_REPLY, false);
        return;
      }
      if (actor.status !== "ok" || !actor.ability.can("manage", "all")) {
        await this.respond(interaction, IMPORT_MEMBERS_REPLIES.notAdmin, false);
        return;
      }
      // Listar a guild + gravar + consultar o Albion passa fácil dos 3 s da interação.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      const summary = await this.importer.import();
      await interaction.editReply({ content: buildImportSummaryReply(summary) });
    } catch (error) {
      this.logger.error(`/${IMPORT_MEMBERS_COMMAND.name} de ${interaction.user.id} falhou: ${String(error)}`);
      await this.respond(interaction, isMissingMembersIntent(error) ? IMPORT_MEMBERS_REPLIES.forbidden : IMPORT_MEMBERS_REPLIES.failed, deferred);
    }
  }

  private async respond(interaction: ImportMembersInteraction, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (error) {
      this.logger.error(`Não consegui responder o /${IMPORT_MEMBERS_COMMAND.name}: ${String(error)}`);
    }
  }
}
