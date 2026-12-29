import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";
import { DiscordJsBlacklistMuralGateway, toMuralPayload, type MuralPost } from "./blacklist-mural.gateway.js";
import { buildMuralContent, muralMark } from "../domain/blacklist-mural.js";

const GUILD = "123456789012345678";
const CANAL = "834567890123456789";
const BOT = "900000000000000001";
const ID = "3f6c1a2e-9b7d-4c8e-a1f0-5d2b7e9c0a13";

const post: MuralPost = (() => {
  const content = buildMuralContent({ id: ID, displayName: "Alfa", publicText: "texto", identifiers: [{ kind: "game_nick", value: "NickAlfa" }], createdAt: new Date("2026-12-28T12:00:00Z") });
  return { content, footer: muralMark(ID, "abcdef12") };
})();

/** Cliente falso do discord.js: um canal por id, com as chamadas registradas. */
function clientWith(channel: Record<string, unknown> | null) {
  const calls: { method: string; args: unknown[] }[] = [];
  const messages = {
    fetch: async (options: unknown) => {
      calls.push({ method: "fetch", args: [options] });
      // Como o discord.js: um Map (Collection) por id, e quem lê usa `.values()`.
      return new Map([
        ["3", { id: "3", author: { id: BOT }, embeds: [{ footer: { text: muralMark(ID, "00000000") } }] }],
        ["2", { id: "2", author: { id: "9" }, embeds: [] }],
      ]);
    },
    edit: async (id: string, payload: unknown) => calls.push({ method: "edit", args: [id, payload] }),
    delete: async (id: string) => calls.push({ method: "delete", args: [id] }),
  };
  const full = channel === null ? null : { messages, send: async (payload: unknown) => (calls.push({ method: "send", args: [payload] }), { id: "77" }), ...channel };
  const client = {
    user: { id: BOT },
    channels: { fetch: async (id: string) => (id === CANAL ? full : null) },
  };
  return { client, calls };
}

const texto = { type: ChannelType.GuildText, guildId: GUILD };

describe("porta do Discord do mural (TASK-114.03)", () => {
  it("publica e edita com allowedMentions vazio: nenhuma mensagem do mural notifica alguém", async () => {
    const { client, calls } = clientWith(texto);
    const gateway = new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD);
    expect(await gateway.post(post)).toBe("77");
    await gateway.edit("77", post);

    for (const call of calls.filter((c) => c.method === "send" || c.method === "edit")) {
      const payload = call.args[call.method === "send" ? 0 : 1] as ReturnType<typeof toMuralPayload>;
      expect(payload.allowedMentions).toEqual({ parse: [] });
      expect(payload.components).toEqual([]);
      expect(payload.embeds[0]!.footer).toEqual({ text: post.footer });
      expect(payload.embeds[0]!.title).toBe("Alfa");
    }
  });

  it("lê as mensagens com autor e rodapé; o cursor só vai quando existe", async () => {
    const { client, calls } = clientWith(texto);
    const gateway = new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD);
    const page = await gateway.readPage(null);
    expect(calls.at(-1)).toEqual({ method: "fetch", args: [{ limit: 100 }] });
    expect(page).toEqual([
      { id: "3", authorId: BOT, footer: muralMark(ID, "00000000") },
      { id: "2", authorId: "9", footer: null },
    ]);
    await gateway.readPage("500");
    expect(calls.at(-1)).toEqual({ method: "fetch", args: [{ limit: 100, before: "500" }] });
  });

  it("apaga pelo id", async () => {
    const { client, calls } = clientWith(texto);
    await new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD).remove("77");
    expect(calls.at(-1)).toEqual({ method: "delete", args: ["77"] });
  });

  it("o id do bot vem do cliente", () => {
    const { client } = clientWith(texto);
    expect(new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD).botUserId()).toBe(BOT);
  });

  it("canal de outra guild, de voz ou inexistente é recusado antes de qualquer escrita", async () => {
    for (const channel of [{ type: ChannelType.GuildText, guildId: "111111111111111111" }, { type: ChannelType.GuildVoice, guildId: GUILD }, null]) {
      const { client, calls } = clientWith(channel);
      const gateway = new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD);
      await expect(gateway.post(post)).rejects.toMatchObject({ code: "BLACKLIST_MURAL_CHANNEL_INVALID" });
      await expect(gateway.readPage(null)).rejects.toMatchObject({ code: "BLACKLIST_MURAL_CHANNEL_INVALID" });
      expect(calls.filter((c) => c.method !== "fetch")).toEqual([]);
    }
  });

  it("canal de anúncios da mesma guild é aceito", async () => {
    const { client } = clientWith({ type: ChannelType.GuildAnnouncement, guildId: GUILD });
    expect(await new DiscordJsBlacklistMuralGateway(client, () => CANAL, GUILD).post(post)).toBe("77");
  });
});
