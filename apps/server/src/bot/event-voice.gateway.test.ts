import { ChannelType, PermissionFlagsBits } from "discord.js";
import { describe, expect, it } from "vitest";
import { DiscordJsEventVoiceGateway, type VoiceClientLike } from "./event-voice.gateway.js";

const GUILD = "100000000000000001";
const CATEGORY = "100000000000000002";
const WAITING = "100000000000000003";
const CALL = "100000000000000010";
const CONNECT = PermissionFlagsBits.Connect;
const VIEW = PermissionFlagsBits.ViewChannel;

type Bits = { allow: bigint; deny: bigint };
const bits = (v: bigint) => ({ bitfield: v, has: (flag: bigint) => (v & flag) === flag });

/**
 * Cliente falso do discord.js para o canal da call. As sobrescritas seguem o mesmo contrato do discord.js:
 * `edit` mescla com a sobrescrita que já existe (true liga o bit, false nega, null zera e preserva o resto),
 * `delete` remove a sobrescrita inteira. Assim o teste prova o efeito real sobre as permissões de quem já existia.
 */
function fakeClient(opts: { channels?: Record<string, { type: number; overwrites?: Record<string, Bits> }>; throwUnknown?: boolean } = {}) {
  const channels = new Map<string, { type: number; cache: Map<string, Bits> }>();
  for (const [id, c] of Object.entries(opts.channels ?? { [CALL]: { type: ChannelType.GuildVoice } })) {
    channels.set(id, { type: c.type, cache: new Map(Object.entries(c.overwrites ?? {})) });
  }
  const calls: { op: string; id: string; options?: unknown; reason?: string }[] = [];

  const client: VoiceClientLike = {
    guilds: {
      async fetch() {
        return {
          channels: {
            async fetch(id: string) {
              const channel = channels.get(id);
              if (!channel) {
                if (opts.throwUnknown) throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
                return null;
              }
              return {
                type: channel.type,
                permissionOverwrites: {
                  cache: {
                    get: (key: string) => {
                      const o = channel.cache.get(key);
                      return o && { allow: bits(o.allow), deny: bits(o.deny) };
                    },
                    entries: function* () {
                      for (const [key, o] of channel.cache) yield [key, { allow: bits(o.allow), deny: bits(o.deny) }] as const;
                    },
                  },
                  async edit(id: string, options: Record<string, boolean | null>, extra?: { reason?: string }) {
                    calls.push({ op: "edit", id, options, reason: extra?.reason });
                    const current = channel.cache.get(id) ?? { allow: 0n, deny: 0n };
                    let { allow, deny } = current;
                    for (const [name, value] of Object.entries(options)) {
                      const flag = name === "Connect" ? CONNECT : VIEW;
                      allow &= ~flag;
                      deny &= ~flag;
                      if (value === true) allow |= flag;
                      if (value === false) deny |= flag;
                    }
                    channel.cache.set(id, { allow, deny });
                  },
                  async delete(id: string, reason?: string) {
                    calls.push({ op: "delete", id, reason });
                    channel.cache.delete(id);
                  },
                },
              };
            },
          },
          members: { fetch: async () => ({ voice: { setChannel: async () => undefined } }) },
        };
      },
    },
  } as unknown as VoiceClientLike;
  return { client, calls, overwrites: (id = CALL) => channels.get(id)!.cache };
}

const gateway = (client: VoiceClientLike) => new DiscordJsEventVoiceGateway(client, GUILD, CATEGORY, WAITING);

describe("DiscordJsEventVoiceGateway: leitura e escrita de Connect (TASK-111)", () => {
  it("lê o @everyone fechado e cada sobrescrita de pessoa, com o que ela tem de fato", async () => {
    const { client } = fakeClient({
      channels: {
        [CALL]: {
          type: ChannelType.GuildVoice,
          overwrites: {
            [GUILD]: { allow: 0n, deny: CONNECT },
            // liberação que o bot põe
            "1": { allow: CONNECT, deny: 0n },
            // liberação feita à mão com outra permissão
            "2": { allow: CONNECT | VIEW, deny: 0n },
            // negada à mão
            "3": { allow: 0n, deny: CONNECT },
          },
        },
      },
    });
    const state = await gateway(client).readCallConnect(CALL);
    expect(state?.everyoneLocked).toBe(true);
    expect(state?.members.get("1")).toEqual({ connectAllowed: true, connectDenied: false, hasOtherBits: false });
    expect(state?.members.get("2")).toEqual({ connectAllowed: true, connectDenied: false, hasOtherBits: true });
    expect(state?.members.get("3")).toEqual({ connectAllowed: false, connectDenied: true, hasOtherBits: false });
    // O @everyone não entra como pessoa.
    expect(state?.members.has(GUILD)).toBe(false);
  });

  it("call aberta: sem sobrescrita do @everyone, everyoneLocked é falso", async () => {
    const { client } = fakeClient({ channels: { [CALL]: { type: ChannelType.GuildVoice } } });
    expect((await gateway(client).readCallConnect(CALL))?.everyoneLocked).toBe(false);
  });

  it("canal apagado (10003) ou que não é de voz devolve null, sem lançar", async () => {
    const missing = fakeClient({ channels: {}, throwUnknown: true });
    expect(await gateway(missing.client).readCallConnect(CALL)).toBeNull();
    const nullish = fakeClient({ channels: {} });
    expect(await gateway(nullish.client).readCallConnect("999")).toBeNull();
    const category = fakeClient({ channels: { [CALL]: { type: ChannelType.GuildCategory } } });
    expect(await gateway(category.client).readCallConnect(CALL)).toBeNull();
  });

  it("grantConnect liga só Connect, com o motivo, e preserva o resto da sobrescrita", async () => {
    const { client, calls, overwrites } = fakeClient({
      channels: { [CALL]: { type: ChannelType.GuildVoice, overwrites: { "1": { allow: VIEW, deny: 0n } } } },
    });
    await gateway(client).grantConnect(CALL, "1", "Lista de inscritos do evento X");
    expect(calls).toEqual([{ op: "edit", id: "1", options: { Connect: true }, reason: "Lista de inscritos do evento X" }]);
    expect(overwrites().get("1")).toEqual({ allow: VIEW | CONNECT, deny: 0n });
  });

  it("revokeConnect sem outras permissões apaga a sobrescrita", async () => {
    const { client, calls, overwrites } = fakeClient({
      channels: { [CALL]: { type: ChannelType.GuildVoice, overwrites: { "1": { allow: CONNECT, deny: 0n } } } },
    });
    await gateway(client).revokeConnect(CALL, "1", "motivo", false);
    expect(calls).toEqual([{ op: "delete", id: "1", reason: "motivo" }]);
    expect(overwrites().has("1")).toBe(false);
  });

  it("revokeConnect com outras permissões só zera Connect e preserva as outras (não destrói sobrescrita à mão)", async () => {
    const { client, calls, overwrites } = fakeClient({
      channels: { [CALL]: { type: ChannelType.GuildVoice, overwrites: { "2": { allow: CONNECT | VIEW, deny: 0n } } } },
    });
    await gateway(client).revokeConnect(CALL, "2", "motivo", true);
    expect(calls.map((c) => c.op)).toEqual(["edit"]);
    expect(calls[0]?.options).toEqual({ Connect: null });
    expect(overwrites().get("2")).toEqual({ allow: VIEW, deny: 0n });
  });
});
