import { Inject, Injectable, Logger } from "@nestjs/common";
import { ChannelType, Client, PermissionFlagsBits } from "discord.js";
import type { SettingItemInspection } from "../domain/app-setting-check.js";
import { DEFAULT_DISCORD_CALL_TIMEOUT_MS, withDeadline } from "../members/ban-role-removal.service.js";
import type { SettingsCatalog, SettingsCatalogItem, SettingsDiscord } from "../settings/settings-discord.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";

type ChannelLike = { id: string; name: string; type: ChannelType; guildId?: string; permissionsFor(member: unknown): { has(flag: bigint): boolean } | null };
type RoleLike = { id: string; name: string; managed: boolean; permissions: { has(flag: bigint): boolean }; position: number; comparePositionTo(other: RoleLike): number };
type EmojiLike = { id: string; name: string | null };
type GuildLike = {
  id: string;
  roles: { everyone: RoleLike; fetch(id?: string): Promise<unknown>; cache: { values(): IterableIterator<RoleLike> } };
  channels: { fetch(id?: string): Promise<unknown> };
  emojis: { fetch(id?: string): Promise<unknown> };
  members: { fetchMe(): Promise<{ roles: { highest: RoleLike }; permissionsIn(channel: unknown): { has(flag: bigint): boolean } }> };
};
export type SettingsGuildClientLike = { guilds: { fetch(id: string): Promise<GuildLike> } };

const TEXT_TYPES: readonly ChannelType[] = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/** Código do Discord para "não existe" (10003 canal, 10011 cargo, 10014 emoji) e o erro do discord.js para canal de outra guild. */
const CHANNEL_NOT_FOUND = [10003, "GuildChannelUnowned"] as const;
const ROLE_NOT_FOUND = [10011] as const;
const EMOJI_NOT_FOUND = [10014] as const;
/** Discord negou o acesso (Missing Access): o item pode existir, mas o bot não o vê. */
const MISSING_ACCESS = 50001;

const UNSEEN = Symbol("unseen");

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
}

/**
 * Busca um item pelo id. Só o "não existe" vira `null`; 50001 vira `UNSEEN`; qualquer outro erro (Discord fora,
 * rede, prazo) sobe para quem chama, que decide o que mostrar. TASK-122, item 1.
 */
async function fetchItem(fetch: () => Promise<unknown>, notFound: readonly unknown[]): Promise<unknown> {
  try {
    return (await fetch()) ?? null;
  } catch (error) {
    const code = errorCode(error);
    if (notFound.includes(code)) return null;
    if (code === MISSING_ACCESS) return UNSEEN;
    throw error;
  }
}

/**
 * Leitura da guild para Configurações (TASK-122) pela conexão do bot. Nada aqui escreve no Discord. Cada chamada
 * tem prazo: Discord lento vira `null`/`undefined` na tela, nunca trava a requisição.
 */
@Injectable()
export class DiscordJsSettingsGateway implements SettingsDiscord {
  private readonly logger = new Logger("Settings");

  constructor(
    @Inject(Client) private readonly client: SettingsGuildClientLike,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  async catalog(): Promise<SettingsCatalog | null> {
    try {
      return await withDeadline(this.readCatalog(), DEFAULT_DISCORD_CALL_TIMEOUT_MS);
    } catch (error) {
      this.logger.warn(`Configurações: não consegui ler a guild para o seletor (${error instanceof Error ? error.message : String(error)}).`);
      return null;
    }
  }

  async inspect(id: string): Promise<SettingItemInspection | null | undefined> {
    try {
      return await withDeadline(this.readItem(id), DEFAULT_DISCORD_CALL_TIMEOUT_MS);
    } catch (error) {
      this.logger.warn(`Configurações: não consegui conferir ${id} no Discord (${error instanceof Error ? error.message : String(error)}).`);
      return undefined;
    }
  }

  private async readCatalog(): Promise<SettingsCatalog> {
    const guild = await this.client.guilds.fetch(this.guildId);
    const channels = (await guild.channels.fetch()) as Map<string, ChannelLike | null>;
    const emojis = (await guild.emojis.fetch()) as Map<string, EmojiLike> | EmojiLike[];
    await guild.roles.fetch();
    const byName = (a: SettingsCatalogItem, b: SettingsCatalogItem) => a.name.localeCompare(b.name, "pt-BR");
    const list = (type: readonly ChannelType[] | ChannelType) =>
      [...channels.values()]
        .filter((c): c is ChannelLike => c !== null && (Array.isArray(type) ? type.includes(c.type) : c.type === type))
        .map((c) => ({ id: c.id, name: c.name }))
        .sort(byName);
    const roles = [...guild.roles.cache.values()]
      .filter((r) => r.id !== guild.id && !r.managed)
      .map((r) => ({ id: r.id, name: r.name }))
      .sort(byName);
    const emojiList = [...(emojis instanceof Map ? emojis.values() : emojis)]
      .map((e) => ({ id: e.id, name: e.name ?? e.id }))
      .sort(byName);
    return { textChannels: list(TEXT_TYPES), voiceChannels: list(ChannelType.GuildVoice), categories: list(ChannelType.GuildCategory), roles, emojis: emojiList };
  }

  private async readItem(id: string): Promise<SettingItemInspection | null> {
    const guild = await this.client.guilds.fetch(this.guildId);
    const me = await guild.members.fetchMe();
    const channel = (await fetchItem(() => guild.channels.fetch(id), CHANNEL_NOT_FOUND)) as ChannelLike | null | typeof UNSEEN;
    if (channel === UNSEEN) return { kind: "unseen" };
    if (channel) {
      const kind = TEXT_TYPES.includes(channel.type) ? "text_channel" : channel.type === ChannelType.GuildVoice ? "voice_channel" : channel.type === ChannelType.GuildCategory ? "category" : "other";
      const botPerms = me.permissionsIn(channel);
      const everyonePerms = channel.permissionsFor(guild.roles.everyone);
      return {
        kind,
        botCanView: botPerms.has(PermissionFlagsBits.ViewChannel),
        botCanSend: botPerms.has(PermissionFlagsBits.SendMessages),
        everyoneCanView: everyonePerms?.has(PermissionFlagsBits.ViewChannel) ?? false,
      };
    }
    const role = (await fetchItem(() => guild.roles.fetch(id), ROLE_NOT_FOUND)) as RoleLike | null | typeof UNSEEN;
    if (role === UNSEEN) return { kind: "unseen" };
    if (role) {
      return {
        kind: "role",
        everyone: role.id === guild.id,
        managed: role.managed,
        administrator: role.permissions.has(PermissionFlagsBits.Administrator),
        aboveBot: role.comparePositionTo(me.roles.highest) > 0,
      };
    }
    const emoji = (await fetchItem(() => guild.emojis.fetch(id), EMOJI_NOT_FOUND)) as EmojiLike | null | typeof UNSEEN;
    if (emoji === UNSEEN) return { kind: "unseen" };
    if (emoji) return { kind: "emoji" };
    return null;
  }
}
