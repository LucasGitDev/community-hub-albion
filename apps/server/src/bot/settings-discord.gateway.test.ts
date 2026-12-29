import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordJsSettingsGateway, type SettingsGuildClientLike } from "./settings-discord.gateway.js";

const GUILD_ID = "100000000000000001";
const TEXT_ID = "200000000000000001";

function apiError(code: number | string, message = "erro do Discord") {
  return Object.assign(new Error(message), { code });
}

const everyone = { id: GUILD_ID, name: "@everyone", managed: false, permissions: { has: () => false }, position: 0, comparePositionTo: () => 0 };

/** Cliente falso: cada fetch responde o que o teste disser. Erro vira rejeição, como no discord.js. */
function fakeClient(options: {
  channel?: () => Promise<unknown>;
  role?: () => Promise<unknown>;
  emoji?: () => Promise<unknown>;
}) {
  const guild = {
    id: GUILD_ID,
    roles: {
      everyone,
      fetch: vi.fn(options.role ?? (async () => { throw apiError(10011, "Unknown Role"); })),
      cache: { values: () => [].values() as IterableIterator<never> },
    },
    channels: { fetch: vi.fn(options.channel ?? (async () => { throw apiError(10003, "Unknown Channel"); })) },
    emojis: { fetch: vi.fn(options.emoji ?? (async () => { throw apiError(10014, "Unknown Emoji"); })) },
    members: {
      fetchMe: async () => ({
        roles: { highest: { comparePositionTo: () => -1 } },
        permissionsIn: () => ({ has: () => true }),
      }),
    },
  };
  const client = { guilds: { fetch: vi.fn(async () => guild) } } as unknown as SettingsGuildClientLike;
  return { client, guild };
}

const textChannel = {
  id: TEXT_ID,
  name: "avisos",
  type: ChannelType.GuildText,
  permissionsFor: () => ({ has: () => false }),
};

describe("DiscordJsSettingsGateway.inspect (TASK-122, item 1)", () => {
  it("canal que existe vira inspeção de canal de texto", async () => {
    const { client } = fakeClient({ channel: async () => textChannel });
    const gateway = new DiscordJsSettingsGateway(client, GUILD_ID);

    await expect(gateway.inspect(TEXT_ID)).resolves.toMatchObject({ kind: "text_channel", botCanView: true, botCanSend: true });
  });

  it("10003 em canal e 10011 em cargo e 10014 em emoji viram null (não existe)", async () => {
    const missing = fakeClient({});
    await expect(new DiscordJsSettingsGateway(missing.client, GUILD_ID).inspect(TEXT_ID)).resolves.toBeNull();

    const unknownRole = fakeClient({ channel: async () => { throw apiError(10003); }, role: async () => { throw apiError(10011); } });
    await expect(new DiscordJsSettingsGateway(unknownRole.client, GUILD_ID).inspect(TEXT_ID)).resolves.toBeNull();

    const unknownEmoji = fakeClient({ emoji: async () => { throw apiError(10014); } });
    await expect(new DiscordJsSettingsGateway(unknownEmoji.client, GUILD_ID).inspect(TEXT_ID)).resolves.toBeNull();
  });

  it("GuildChannelUnowned (canal de outra guild) vira null", async () => {
    const { client } = fakeClient({ channel: async () => { throw apiError("GuildChannelUnowned"); } });

    await expect(new DiscordJsSettingsGateway(client, GUILD_ID).inspect(TEXT_ID)).resolves.toBeNull();
  });

  it("50001 (sem acesso) vira inspeção 'unseen', que é aviso e não recusa", async () => {
    const { client } = fakeClient({ channel: async () => { throw apiError(50001, "Missing Access"); } });

    await expect(new DiscordJsSettingsGateway(client, GUILD_ID).inspect(TEXT_ID)).resolves.toEqual({ kind: "unseen" });
  });

  it("50001 no emoji também vira 'unseen', não null", async () => {
    const { client } = fakeClient({ emoji: async () => { throw apiError(50001, "Missing Access"); } });

    await expect(new DiscordJsSettingsGateway(client, GUILD_ID).inspect(TEXT_ID)).resolves.toEqual({ kind: "unseen" });
  });

  it("erro que não é de 'não existe' nem de acesso (Discord fora) sobe e inspect devolve undefined", async () => {
    const { client } = fakeClient({ channel: async () => { throw apiError(500, "Internal Server Error"); } });
    const gateway = new DiscordJsSettingsGateway(client, GUILD_ID);

    await expect(gateway.inspect(TEXT_ID)).resolves.toBeUndefined();
  });

  it("falha de rede (sem código) também devolve undefined, não null", async () => {
    const { client } = fakeClient({ channel: async () => { throw new Error("socket hang up"); } });

    await expect(new DiscordJsSettingsGateway(client, GUILD_ID).inspect(TEXT_ID)).resolves.toBeUndefined();
  });
});
