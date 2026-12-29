import { Inject, Injectable, Logger } from "@nestjs/common";
import type { DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { Context, Options, SlashCommand, StringOption, UserOption } from "necord";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { isConfiguredGuild, REGISTER_COMMAND, REGISTER_REFERRER_OPTION, REGISTER_REPLIES } from "../domain/register-nick.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import { registerNickFromDiscord } from "./register-nick.flow.js";
import type { ReferrerPick } from "./referral.command.js";

export class RegisterNickOptions {
  @StringOption({
    name: REGISTER_COMMAND.option.name,
    description: REGISTER_COMMAND.option.description,
    required: true,
    min_length: REGISTER_COMMAND.option.minLength,
    max_length: REGISTER_COMMAND.option.maxLength,
  })
  nick!: string;

  /**
   * Quem indicou (TASK-123): opcional no comando, porque o membro aprovado troca de nick por ele. Quem precisa
   * de indicação e não preenche é recusado, e a resposta manda repetir o comando com a opção.
   */
  @UserOption({ name: REGISTER_REFERRER_OPTION.name, description: REGISTER_REFERRER_OPTION.description, required: false })
  indicado_por?: ReferrerPick;
}

/** Subconjunto de ChatInputCommandInteraction usado aqui (testes simulam). */
export interface SlashInteractionLike {
  guildId: string | null;
  user: { id: string; username: string; globalName: string | null; avatar: string | null };
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
}

/**
 * `/registrar nick:<nick>` (TASK-035): membro registra ou troca o nick sem abrir o painel. Só autentica pela interação
 * na guild configurada e chama o NickRegistrationService (mesmo caminho do POST /api/me/nick, doc-002).
 */
@Injectable()
export class RegisterNickCommand {
  private readonly logger = new Logger("RegisterNickCommand");

  constructor(
    private readonly registration: NickRegistrationService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  @SlashCommand({ name: REGISTER_COMMAND.name, description: REGISTER_COMMAND.description })
  async onRegister(@Context() [interaction]: [SlashInteractionLike], @Options() { nick, indicado_por: picked }: RegisterNickOptions): Promise<void> {
    if (!isConfiguredGuild(interaction.guildId, this.guildId)) {
      await this.respond(interaction, REGISTER_REPLIES.wrongGuild, false);
      return;
    }
    let deferred = false;
    try {
      // Banco + hooks (embed da staff no Discord) podem passar dos 3 s da interação: adia com resposta efêmera.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      const { user } = interaction;
      // TASK-112: banido não troca nick nem declara indicação (o fluxo compartilhado recusa antes de tocar a conta).
      // TASK-123: a indicação é conferida dentro do registro, antes de qualquer escrita.
      const referrer = picked ? { discordId: picked.id, label: picked.globalName ?? picked.username } : null;
      const outcome = await registerNickFromDiscord(this.handle, this.registration, { discordId: user.id, discordUsername: user.username, displayName: user.globalName, avatar: user.avatar }, nick, referrer, "command");
      if (outcome.banned) {
        await interaction.editReply({ content: BOT_BANNED_REPLY });
        return;
      }
      await interaction.editReply({ content: outcome.reply });
    } catch (error) {
      this.logger.error(`/registrar de ${interaction.user.id} falhou: ${String(error)}`);
      await this.respond(interaction, REGISTER_REPLIES.failed, deferred);
    }
  }

  private async respond(interaction: SlashInteractionLike, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (error) {
      this.logger.error(`Não consegui responder o /registrar: ${String(error)}`);
    }
  }
}
