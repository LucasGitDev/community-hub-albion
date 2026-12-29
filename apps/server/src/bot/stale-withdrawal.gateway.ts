import { Inject, Injectable } from "@nestjs/common";
import { Client } from "discord.js";
import type { EmbedView } from "../domain/embed-view.js";
import { DiscordChannelGateway, type ChannelClientLike } from "./discord-channel.gateway.js";
import { DISCORD_STAFF_CHANNEL_ID } from "./staff-channel.gateway.js";
import type { ChannelPort } from "./channel-port.js";

export const STALE_WITHDRAWAL_GATEWAY = Symbol("STALE_WITHDRAWAL_GATEWAY");

/** Porta do aviso de saque parado (TASK-109): posta no canal da staff. Testes usam fake; erro do Discord sobe para quem chama. */
export interface StaleWithdrawalGateway {
  post(view: EmbedView): Promise<string>;
}

/** Mesmo canal da staff da fila de nick e do aviso da blacklist (TASK-122: uma configuração só). */
@Injectable()
export class DiscordJsStaleWithdrawalGateway extends DiscordChannelGateway implements StaleWithdrawalGateway {
  constructor(
    @Inject(Client) client: ChannelClientLike,
    @Inject(DISCORD_STAFF_CHANNEL_ID) channelId: ChannelPort,
  ) {
    super(client, channelId, "STAFF_CHANNEL_NOT_TEXT", "O canal da staff");
  }
}
