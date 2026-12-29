import { Inject, Injectable } from "@nestjs/common";
import { ChannelType, Client } from "discord.js";
import { MURAL_COLOR, type MuralContent } from "../domain/blacklist-mural.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import type { ChannelPort } from "./channel-port.js";

export const MURAL_CHANNEL_GATEWAY = Symbol("MURAL_CHANNEL_GATEWAY");
export const DISCORD_BLACKLIST_CHANNEL_ID = Symbol("DISCORD_BLACKLIST_CHANNEL_ID");

/** Mensagem que o bot lê do canal: só o que a reconciliação precisa (autor e texto do rodapé). */
export interface MuralMessage {
  id: string;
  authorId: string;
  footer: string | null;
}

/** O que o bot publica ou edita: conteúdo do embed e a marca do rodapé. */
export interface MuralPost {
  content: MuralContent;
  footer: string;
}

/**
 * Porta do canal do mural (TASK-114.03). Erros do Discord sobem com `code`, e o serviço decide o que é fatal.
 * `readPage` devolve até 100 mensagens, da mais nova para a mais antiga, antes de `before` (ou da última, se nulo).
 */
export interface MuralChannelGateway {
  /** Id do próprio bot, ou `null` enquanto o cliente não conectou. */
  botUserId(): string | null;
  readPage(before: string | null): Promise<MuralMessage[]>;
  post(message: MuralPost): Promise<string>;
  edit(messageId: string, message: MuralPost): Promise<void>;
  remove(messageId: string): Promise<void>;
}

/** Tamanho da página de leitura (máximo do Discord). */
export const MURAL_PAGE_SIZE = 100;

/**
 * Payload da API a partir do conteúdo do mural. `allowedMentions` vazio em publicar e editar: nenhuma mensagem do
 * mural menciona ou notifica alguém, mesmo que um texto digitado tenha uma menção (o escape já quebra, isto é a rede).
 */
export function toMuralPayload(post: MuralPost) {
  return {
    embeds: [
      {
        title: post.content.title,
        ...(post.content.description !== undefined ? { description: post.content.description } : {}),
        color: MURAL_COLOR,
        fields: post.content.fields.map((f) => ({ name: f.name, value: f.value, inline: false })),
        footer: { text: post.footer },
      },
    ],
    components: [],
    allowedMentions: { parse: [] as never[] },
  };
}

type MuralChannelLike = {
  type: ChannelType;
  guildId?: string;
  send?: (payload: ReturnType<typeof toMuralPayload>) => Promise<{ id: string }>;
  messages?: {
    /** O discord.js devolve um `Collection` (um Map): quem lê as mensagens usa `.values()`, não o próprio objeto. */
    fetch(options: { limit: number; before?: string }): Promise<{ values(): Iterable<{ id: string; author: { id: string }; embeds: { footer?: { text?: string | null } | null }[] }> }>;
    edit(id: string, payload: ReturnType<typeof toMuralPayload>): Promise<unknown>;
    delete(id: string): Promise<unknown>;
  };
};

const MURAL_CHANNEL_TYPES: readonly ChannelType[] = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/**
 * Implementação discord.js. O canal é validado antes de qualquer leitura ou escrita: outro servidor ou tipo que não
 * é texto/anúncios vira erro `BLACKLIST_MURAL_CHANNEL_INVALID`. A leitura de embed do próprio bot não depende do
 * intent de conteúdo de mensagem.
 */
@Injectable()
export class DiscordJsBlacklistMuralGateway implements MuralChannelGateway {
  constructor(
    @Inject(Client) private readonly client: { user?: { id: string } | null; channels: { fetch(id: string): Promise<unknown> } },
    @Inject(DISCORD_BLACKLIST_CHANNEL_ID) private readonly channelPort: ChannelPort,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  botUserId(): string | null {
    return this.client.user?.id ?? null;
  }

  async readPage(before: string | null): Promise<MuralMessage[]> {
    const channel = await this.channel();
    const page = await channel.messages.fetch({ limit: MURAL_PAGE_SIZE, ...(before ? { before } : {}) });
    return [...page.values()].map((m) => ({ id: m.id, authorId: m.author.id, footer: m.embeds[0]?.footer?.text ?? null }));
  }

  async post(message: MuralPost): Promise<string> {
    const channel = await this.channel();
    if (!channel.send) throw invalid();
    return (await channel.send(toMuralPayload(message))).id;
  }

  async edit(messageId: string, message: MuralPost): Promise<void> {
    const channel = await this.channel();
    await channel.messages.edit(messageId, toMuralPayload(message));
  }

  async remove(messageId: string): Promise<void> {
    const channel = await this.channel();
    await channel.messages.delete(messageId);
  }

  private async channel(): Promise<Required<Pick<MuralChannelLike, "send" | "messages">>> {
    const channelId = this.channelPort();
    if (!channelId) throw invalid();
    const channel = (await this.client.channels.fetch(channelId)) as MuralChannelLike | null;
    if (!channel?.send || !channel.messages || channel.guildId !== this.guildId || !MURAL_CHANNEL_TYPES.includes(channel.type)) throw invalid();
    return channel as Required<Pick<MuralChannelLike, "send" | "messages">>;
  }
}

function invalid(): Error {
  return Object.assign(new Error("Canal do mural não é de texto ou de anúncios desta guild"), { code: "BLACKLIST_MURAL_CHANNEL_INVALID" });
}
