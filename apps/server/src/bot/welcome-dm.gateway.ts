import { Inject, Injectable } from "@nestjs/common";
import { Client } from "discord.js";
import { isUnknownMember } from "../domain/discord-errors.js";
import type { EmbedView } from "../domain/embed-view.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import { toMessagePayload } from "./embed-message.js";

export const WELCOME_GATEWAY = Symbol("WELCOME_GATEWAY");
export const WELCOME_PUBLIC_URL = Symbol("WELCOME_PUBLIC_URL");

/** Porta das boas-vindas (TASK-120): mensagem no privado e consulta de entrada no servidor. Testes usam fake. */
export interface WelcomeGateway {
  /** Embed no privado. Com a DM fechada o Discord lança (50007): quem chama loga e segue. */
  sendDirect(discordId: string, view: EmbedView): Promise<void>;
  /** Está no servidor configurado agora (sem cache). Erro que não seja "fora do servidor" sobe para quem chama. */
  isGuildMember(discordId: string): Promise<boolean>;
}

type WelcomeClientLike = {
  users: { fetch(id: string): Promise<{ send(payload: unknown): Promise<unknown> }> };
  guilds: { fetch(id: string): Promise<{ members: { fetch(options: { user: string; force: boolean }): Promise<unknown> } }> };
};

@Injectable()
export class DiscordJsWelcomeGateway implements WelcomeGateway {
  constructor(
    @Inject(Client) private readonly client: WelcomeClientLike,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  async sendDirect(discordId: string, view: EmbedView): Promise<void> {
    const user = await this.client.users.fetch(discordId);
    await user.send(toMessagePayload(view));
  }

  async isGuildMember(discordId: string): Promise<boolean> {
    const guild = await this.client.guilds.fetch(this.guildId);
    try {
      await guild.members.fetch({ user: discordId, force: true });
      return true;
    } catch (error) {
      if (isUnknownMember(error)) return false;
      throw error;
    }
  }
}
