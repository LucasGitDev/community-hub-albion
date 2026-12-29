import { Inject, Injectable } from "@nestjs/common";
import { Client, PermissionFlagsBits } from "discord.js";
import type { MemberRolesSnapshot } from "../domain/ban-role-removal.js";

export const DISCORD_GUILD_GATEWAY = Symbol("DISCORD_GUILD_GATEWAY");
export const DISCORD_GUILD_ID = Symbol("DISCORD_GUILD_ID");

/** Porta das escritas na guild (TASK-014). Testes usam fake; erros do Discord sobem para o chamador tratar. */
export interface DiscordGuildGateway {
  setNickname(discordId: string, nick: string, reason: string): Promise<void>;
  addRole(discordId: string, roleId: string, reason: string): Promise<void>;
  /** Tira o cargo (TASK-050: cargo Membro sai no banimento). Não expulsa nem bane da guild. */
  removeRole(discordId: string, roleId: string, reason: string): Promise<void>;
  /**
   * Retrato dos cargos da pessoa e do bot, lido agora, sem cache (TASK-113). Quem não está na guild sobe como
   * erro 10007, que o chamador trata como "fora do servidor".
   */
  readMemberRoles(discordId: string): Promise<MemberRolesSnapshot>;
}

/** Discord não deixa bot alterar apelido do dono da guild. */
export const GUILD_OWNER_NICKNAME = "GUILD_OWNER_NICKNAME";

type RoleLike = { id: string; name: string; position: number; managed: boolean };
type MemberLike = {
  /** Apelido do servidor (null = sem apelido). Vem de `members.fetch` com `force`. */
  nickname?: string | null;
  setNickname(nick: string, reason?: string): Promise<unknown>;
  roles: {
    add(roleId: string, reason?: string): Promise<unknown>;
    remove(roleId: string, reason?: string): Promise<unknown>;
    cache: { values(): IterableIterator<RoleLike> };
    highest: { position: number };
  };
  permissions: { has(flag: bigint): boolean };
};
type GuildLike = {
  ownerId: string;
  members: {
    fetch(id: string | { user: string; force: boolean }): Promise<MemberLike>;
    fetchMe(): Promise<MemberLike>;
  };
};
export type GuildClientLike = { guilds: { fetch(id: string): Promise<GuildLike> } };

@Injectable()
export class DiscordJsGuildGateway implements DiscordGuildGateway {
  constructor(
    @Inject(Client) private readonly client: GuildClientLike,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  async setNickname(discordId: string, nick: string, reason: string): Promise<void> {
    const guild = await this.client.guilds.fetch(this.guildId);
    // `force`: o apelido que vale é o atual do Discord, não o do cache. Se já é o desejado, está feito, até para o dono
    // (ele muda o apelido à mão e a nova tentativa só confirma: TASK-106, ajuste 1).
    const member = await guild.members.fetch({ user: discordId, force: true });
    if (member.nickname === nick) return;
    if (guild.ownerId === discordId) {
      throw Object.assign(new Error("Dono da guild: Discord não permite bot alterar o apelido"), { code: GUILD_OWNER_NICKNAME });
    }
    await member.setNickname(nick, reason);
  }

  async addRole(discordId: string, roleId: string, reason: string): Promise<void> {
    const guild = await this.client.guilds.fetch(this.guildId);
    const member = await guild.members.fetch(discordId);
    await member.roles.add(roleId, reason);
  }

  async removeRole(discordId: string, roleId: string, reason: string): Promise<void> {
    const guild = await this.client.guilds.fetch(this.guildId);
    const member = await guild.members.fetch(discordId);
    await member.roles.remove(roleId, reason);
  }

  async readMemberRoles(discordId: string): Promise<MemberRolesSnapshot> {
    const guild = await this.client.guilds.fetch(this.guildId);
    // `force`: a decisão de remover precisa do cargo que a pessoa tem agora, não do que o cache lembra.
    const member = await guild.members.fetch({ user: discordId, force: true });
    const me = await guild.members.fetchMe();
    return {
      isOwner: guild.ownerId === discordId,
      botCanManageRoles: me.permissions.has(PermissionFlagsBits.ManageRoles),
      botTopPosition: me.roles.highest.position,
      // O @everyone tem o id da própria guild e nunca é removível: fica fora da lista.
      roles: [...member.roles.cache.values()]
        .filter((role) => role.id !== this.guildId)
        .map((role) => ({ id: role.id, name: role.name, position: role.position, managed: role.managed })),
    };
  }
}
