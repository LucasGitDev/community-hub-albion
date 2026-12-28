import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { BotModule } from "./bot.module.js";
import { DISCORD_GUILD_GATEWAY, DiscordJsGuildGateway, GUILD_OWNER_NICKNAME, type GuildClientLike } from "./discord-guild.gateway.js";

const GUILD = "123456789012345678";
const OWNER = "900000000000000001";
const MEMBER = "400000000000000001";

function setup() {
  const setNickname = vi.fn().mockResolvedValue(undefined);
  const add = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn().mockResolvedValue(undefined);
  const membersFetch = vi.fn().mockResolvedValue({ setNickname, roles: { add, remove } });
  const guildsFetch = vi.fn().mockResolvedValue({ ownerId: OWNER, members: { fetch: membersFetch } });
  const client: GuildClientLike = { guilds: { fetch: guildsFetch } };
  return { gateway: new DiscordJsGuildGateway(client, GUILD), setNickname, add, remove, membersFetch, guildsFetch };
}

describe("DiscordJsGuildGateway (TASK-014, client falso)", () => {
  it("setNickname busca guild e membro e aplica com motivo", async () => {
    const { gateway, setNickname, membersFetch, guildsFetch } = setup();
    await gateway.setNickname(MEMBER, "Lucas", "motivo");
    expect(guildsFetch).toHaveBeenCalledWith(GUILD);
    expect(membersFetch).toHaveBeenCalledWith(MEMBER);
    expect(setNickname).toHaveBeenCalledWith("Lucas", "motivo");
  });

  it("addRole adiciona o cargo ao membro", async () => {
    const { gateway, add } = setup();
    await gateway.addRole(MEMBER, "323456789012345678", "motivo");
    expect(add).toHaveBeenCalledWith("323456789012345678", "motivo");
  });

  it("removeRole tira o cargo do membro sem expulsar ninguém da guild (TASK-050)", async () => {
    const { gateway, remove, membersFetch, guildsFetch } = setup();
    await gateway.removeRole(MEMBER, "323456789012345678", "Banido no painel: roubou o loot");
    expect(guildsFetch).toHaveBeenCalledWith(GUILD);
    expect(membersFetch).toHaveBeenCalledWith(MEMBER);
    expect(remove).toHaveBeenCalledWith("323456789012345678", "Banido no painel: roubou o loot");
  });

  it("dono da guild: erro claro sem chamar o Discord", async () => {
    const { gateway, setNickname } = setup();
    await expect(gateway.setNickname(OWNER, "Dono", "m")).rejects.toMatchObject({ code: GUILD_OWNER_NICKNAME });
    expect(setNickname).not.toHaveBeenCalled();
  });
});

describe("DiscordJsGuildGateway.readMemberRoles (TASK-113)", () => {
  const EVERYONE = GUILD;

  function guildWith(opts: { ownerId?: string; memberRoles?: { id: string; name: string; position: number; managed: boolean }[]; botPerm?: boolean; botTop?: number; memberError?: unknown }) {
    const memberFetch = vi.fn(async () => {
      if (opts.memberError) throw opts.memberError;
      const roles = [{ id: EVERYONE, name: "@everyone", position: 0, managed: false }, ...(opts.memberRoles ?? [])];
      return { roles: { cache: new Map(roles.map((r) => [r.id, r])), add: vi.fn(), remove: vi.fn(), highest: { position: 0 } }, permissions: { has: () => false } };
    });
    const me = { roles: { highest: { position: opts.botTop ?? 10 }, cache: new Map(), add: vi.fn(), remove: vi.fn() }, permissions: { has: vi.fn(() => opts.botPerm ?? true) } };
    const guild = { ownerId: opts.ownerId ?? OWNER, members: { fetch: memberFetch, fetchMe: vi.fn(async () => me) } };
    // O dublê cobre só o que a leitura usa; o resto do cliente do discord.js não entra aqui.
    const client = { guilds: { fetch: vi.fn(async () => guild) } } as unknown as GuildClientLike;
    return { gateway: new DiscordJsGuildGateway(client, GUILD), memberFetch, me };
  }

  it("lê o membro sem cache, tira o @everyone e traz o retrato do bot", async () => {
    const { gateway, memberFetch } = guildWith({
      memberRoles: [{ id: "r1", name: "Membro", position: 3, managed: false }],
      botTop: 7,
    });
    const snapshot = await gateway.readMemberRoles(MEMBER);
    expect(memberFetch).toHaveBeenCalledWith({ user: MEMBER, force: true });
    expect(snapshot).toEqual({
      isOwner: false,
      botCanManageRoles: true,
      botTopPosition: 7,
      roles: [{ id: "r1", name: "Membro", position: 3, managed: false }],
    });
  });

  it("marca o dono e a falta de Gerenciar Cargos do bot", async () => {
    const { gateway } = guildWith({ ownerId: MEMBER, botPerm: false });
    expect(await gateway.readMemberRoles(MEMBER)).toMatchObject({ isOwner: true, botCanManageRoles: false });
  });

  it("quem não está na guild sobe como erro 10007, sem inventar cargo", async () => {
    const { gateway } = guildWith({ memberError: Object.assign(new Error("Unknown Member"), { code: 10007 }) });
    await expect(gateway.readMemberRoles(MEMBER)).rejects.toMatchObject({ code: 10007 });
  });
});

describe("BotModule.register", () => {
  it("exporta a porta da guild: o banimento (AuthModule) precisa dela para tirar cargos (TASK-113)", () => {
    const dynamic = BotModule.register({ DISCORD_TOKEN: "a.b.c", GUILD_ID: GUILD, DISCORD_MEMBER_ROLE_ID: "323456789012345678", DISCORD_STAFF_CHANNEL_ID: "423456789012345678", DISCORD_EVENTS_CHANNEL_ID: "523456789012345678", DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678", DISCORD_EVENT_CATEGORY_ID: "723456789012345678", DISCORD_BUFFUNFA_EMOJI_ID: undefined, BUFFUNFA_EMOJI_FILE: "/tmp/buffunfa.png" });
    expect(dynamic.exports).toContain(DISCORD_GUILD_GATEWAY);
  });

  it("exige DISCORD_MEMBER_ROLE_ID", () => {
    expect(() => BotModule.register({ DISCORD_TOKEN: "a.b.c", GUILD_ID: GUILD, DISCORD_MEMBER_ROLE_ID: undefined, DISCORD_STAFF_CHANNEL_ID: "423456789012345678", DISCORD_EVENTS_CHANNEL_ID: "523456789012345678", DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678", DISCORD_EVENT_CATEGORY_ID: "723456789012345678", DISCORD_BUFFUNFA_EMOJI_ID: undefined, BUFFUNFA_EMOJI_FILE: "/tmp/buffunfa.png" })).toThrow("DISCORD_MEMBER_ROLE_ID");
  });
});
