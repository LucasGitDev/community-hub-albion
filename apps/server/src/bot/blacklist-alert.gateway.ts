import { Inject, Injectable } from "@nestjs/common";
import { Client } from "discord.js";
import type { EmbedView } from "../domain/embed-view.js";
import { DiscordChannelGateway, type ChannelClientLike } from "./discord-channel.gateway.js";
import { DISCORD_STAFF_CHANNEL_ID } from "./staff-channel.gateway.js";
import type { ChannelPort } from "./channel-port.js";

export const BLACKLIST_ALERT_GATEWAY = Symbol("BLACKLIST_ALERT_GATEWAY");

/** Porta do aviso da blacklist (TASK-114.04): posta no canal da staff, o mesmo da fila de nick. Testes usam fake. */
export interface BlacklistAlertGateway {
  post(view: EmbedView): Promise<string>;
}

/** Canal da staff, o mesmo da fila de nick. Erro do Discord sobe para quem chama. */
@Injectable()
export class DiscordJsBlacklistAlertGateway extends DiscordChannelGateway implements BlacklistAlertGateway {
  constructor(
    @Inject(Client) client: ChannelClientLike,
    @Inject(DISCORD_STAFF_CHANNEL_ID) channelId: ChannelPort,
  ) {
    super(client, channelId, "STAFF_CHANNEL_NOT_TEXT", "O canal da staff");
  }
}
