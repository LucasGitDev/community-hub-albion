import { Inject, Injectable, Logger } from "@nestjs/common";
import { getNickStatus, type DbHandle } from "@albion-hub/db";
import { Context, type ContextOf, On } from "necord";
import { loadBotActor } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import { buildWelcomeEmbed, shouldSendWelcome } from "../domain/welcome-dm.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import { WELCOME_GATEWAY, WELCOME_PUBLIC_URL, type WelcomeGateway } from "./welcome-dm.gateway.js";

type MemberLike = Pick<ContextOf<"guildMemberAdd">[0], "user" | "guild">;

/**
 * Boas-vindas no privado (TASK-120, NJ5/NJ6). Quem entra no servidor configurado recebe o embed com o botão de
 * registrar o nick. Não cria conta (a conta nasce no envio do formulário). Falha vira uma linha de log: nunca
 * exceção e nunca mensagem pública. Só lê o banco depois de descartar bot e outro servidor.
 */
@Injectable()
export class WelcomeListener {
  private readonly logger = new Logger("WelcomeListener");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(WELCOME_GATEWAY) private readonly gateway: WelcomeGateway,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
    @Inject(WELCOME_PUBLIC_URL) private readonly publicUrl: string | null,
  ) {}

  @On("guildMemberAdd")
  async onMemberAdd(@Context() [member]: [MemberLike]): Promise<void> {
    const discordId = member.user.id;
    if (member.guild.id !== this.guildId || member.user.bot) return;
    try {
      const actor = await loadBotActor(this.handle.db, { discordId });
      let hasApprovedNick = false;
      let hasPendingRequest = false;
      if (actor.status === "ok") {
        const status = await getNickStatus(this.handle.db, actor.userId);
        hasApprovedNick = status.gameNick !== null;
        hasPendingRequest = status.pending !== null;
      }
      if (!shouldSendWelcome({ isBot: false, inConfiguredGuild: true, actor: actor.status, hasApprovedNick, hasPendingRequest })) return;
      await this.gateway.sendDirect(discordId, buildWelcomeEmbed({ guildName: member.guild.name, publicUrl: this.publicUrl }));
    } catch (error) {
      this.logger.warn(`Boas-vindas no privado não enviadas para ${discordId}: ${describeDiscordError(error)}`);
    }
  }
}
