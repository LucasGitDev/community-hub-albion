import type { EmbedView } from "../domain/embed-view.js";
import { configMissingError } from "../domain/discord-errors.js";
import { toMessagePayload, type EmbedChannelGateway, type MessagePayload } from "./embed-message.js";

type ChannelLike = { send?: (payload: MessagePayload) => Promise<{ id: string }>; messages?: { edit(id: string, payload: MessagePayload): Promise<unknown> } };
export type ChannelClientLike = { channels: { fetch(id: string): Promise<ChannelLike | null> } };

/**
 * Publica e edita embeds num canal de texto fixo. Base do canal da staff (TASK-015) e do canal de
 * eventos (TASK-022): o que muda entre eles é só a env do canal. Erro do Discord sobe para o chamador
 * logar com `describeDiscordError` — aqui nada é engolido.
 */
export abstract class DiscordChannelGateway implements EmbedChannelGateway {
  protected constructor(
    protected readonly client: ChannelClientLike,
    /** Id do canal lido na hora do uso (TASK-122): o admin troca em Configurações sem reiniciar. */
    private readonly channelPort: () => string | null,
    /** Código do erro quando o canal não serve. */
    private readonly notTextCode: string,
    /** Nome do canal em PT-BR para a frase de "não configurado". */
    private readonly label: string,
  ) {}

  async post(view: EmbedView): Promise<string> {
    const channel = await this.channel();
    const message = await channel.send(toMessagePayload(view));
    return message.id;
  }

  async edit(messageId: string, view: EmbedView): Promise<void> {
    const channel = await this.channel();
    await channel.messages.edit(messageId, toMessagePayload(view));
  }

  private async channel(): Promise<Required<ChannelLike>> {
    const channelId = this.channelPort();
    if (!channelId) throw configMissingError(this.label);
    const channel = await this.client.channels.fetch(channelId);
    if (!channel?.send || !channel.messages) throw Object.assign(new Error("Canal do bot não é de texto"), { code: this.notTextCode });
    return channel as Required<ChannelLike>;
  }
}
