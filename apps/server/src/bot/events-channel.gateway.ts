import { Inject, Injectable } from "@nestjs/common";
import { ChannelType, Client } from "discord.js";
import type { EmbedView } from "../domain/embed-view.js";
import { DiscordChannelGateway, type ChannelClientLike } from "./discord-channel.gateway.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import { toMessagePayload, type MessagePayload } from "./embed-message.js";
import type { ChannelPort } from "./channel-port.js";

export const EVENTS_CHANNEL_GATEWAY = Symbol("EVENTS_CHANNEL_GATEWAY");
export const DISCORD_EVENTS_CHANNEL_ID = Symbol("DISCORD_EVENTS_CHANNEL_ID");

/**
 * Porta das mensagens do evento. O canal principal (TASK-022) é um só, escolhido em Configurações
 * (TASK-122), e todo evento aberto ganha nele uma mensagem com os botões de role: a v1
 * tem uma guild só (Q4) e a galera acompanha a agenda num lugar. As cópias (TASK-062) vão para qualquer
 * canal de texto ou de anúncios **dessa** guild que o caller escolher.
 */
export interface EventsChannelGateway {
  /** Canal principal (null = não escolhido): republicar nele não cria cópia. */
  mainChannelId(): string | null;
  /** Publica o embed do evento e devolve o id da mensagem. */
  postEvent(view: EmbedView): Promise<string>;
  editEvent(messageId: string, view: EmbedView): Promise<void>;
  /** Publica uma cópia no canal informado e devolve o id da mensagem. */
  postCopy(channelId: string, view: EmbedView): Promise<string>;
  editCopy(channelId: string, messageId: string, view: EmbedView): Promise<void>;
  /** Apaga uma cópia que não pôde ser registrada: sem linha no banco ela nunca mais atualizaria. */
  deleteCopy(channelId: string, messageId: string): Promise<void>;
}

type CopyChannelLike = {
  type: ChannelType;
  guildId?: string;
  send?: (payload: MessagePayload) => Promise<{ id: string }>;
  messages?: { edit(id: string, payload: MessagePayload): Promise<unknown>; delete(id: string): Promise<unknown> };
};

const COPY_CHANNEL_TYPES: readonly ChannelType[] = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

@Injectable()
export class DiscordJsEventsChannelGateway extends DiscordChannelGateway implements EventsChannelGateway {
  constructor(
    @Inject(Client) client: ChannelClientLike,
    @Inject(DISCORD_EVENTS_CHANNEL_ID) private readonly mainChannel: ChannelPort,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {
    super(client, mainChannel, "EVENTS_CHANNEL_NOT_TEXT", "O canal de eventos");
  }

  mainChannelId(): string | null {
    return this.mainChannel();
  }

  postEvent(view: EmbedView): Promise<string> {
    return this.post(view);
  }

  editEvent(messageId: string, view: EmbedView): Promise<void> {
    return this.edit(messageId, view);
  }

  async postCopy(channelId: string, view: EmbedView): Promise<string> {
    const message = await (await this.copyChannel(channelId)).send(toMessagePayload(view));
    return message.id;
  }

  async editCopy(channelId: string, messageId: string, view: EmbedView): Promise<void> {
    await (await this.copyChannel(channelId)).messages.edit(messageId, toMessagePayload(view));
  }

  async deleteCopy(channelId: string, messageId: string): Promise<void> {
    await (await this.copyChannel(channelId)).messages.delete(messageId);
  }

  /** Canal de outra guild ou que não é de texto/anúncios é recusado antes de qualquer escrita. */
  private async copyChannel(channelId: string): Promise<Required<CopyChannelLike>> {
    const channel = (await this.client.channels.fetch(channelId)) as CopyChannelLike | null;
    if (!channel?.send || !channel.messages || channel.guildId !== this.guildId || !COPY_CHANNEL_TYPES.includes(channel.type))
      throw Object.assign(new Error("Canal não aceita a publicação do evento"), { code: "EVENT_COPY_CHANNEL_INVALID" });
    return channel as Required<CopyChannelLike>;
  }
}
