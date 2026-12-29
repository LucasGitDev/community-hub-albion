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
 * Discord e cliente falsos, com os dois comportamentos do discord.js 14.27 que quebram o gateway (TASK-111):
 *
 * 1. **Cache de canal.** `channels.fetch(id)` sem `force` devolve o objeto que já está no cache, e as
 *    sobrescritas desse objeto são um retrato da última leitura. Escrita no Discord **não** atualiza o retrato
 *    (quem atualiza é o evento do Discord, que o teste não recebe). `edit` mescla os bits com o retrato do
 *    objeto em que foi chamado, e grava o resultado no Discord.
 * 2. **Tipo da sobrescrita.** `edit` sem `type` procura a pessoa no cache de usuários e lança `InvalidType`
 *    quando ela não está lá. `delete` por id não precisa disso.
 */
function fakeDiscord(opts: { throwUnknown?: boolean; usersCache?: string[] } = {}) {
  const real = new Map<string, { type: number; overwrites: Map<string, Bits> }>([
    [CALL, { type: ChannelType.GuildVoice, overwrites: new Map() }],
  ]);
  const usersCache = new Set(opts.usersCache ?? []);
  const calls: { op: "edit" | "delete"; id: string; options?: Record<string, boolean | null>; type?: number }[] = [];
  const objects = new Map<string, ReturnType<typeof channelObject>>();

  function channelObject(id: string, cache: Map<string, Bits>) {
    return {
      type: real.get(id)!.type,
      permissionOverwrites: {
        cache: {
          get: (key: string) => {
            const o = cache.get(key);
            return o && { allow: bits(o.allow), deny: bits(o.deny) };
          },
          entries: function* () {
            for (const [key, o] of cache) yield [key, { allow: bits(o.allow), deny: bits(o.deny) }] as const;
          },
        },
        async edit(target: string, options: Record<string, boolean | null>, extra?: { reason?: string; type?: number }) {
          if (extra?.type === undefined && !usersCache.has(target)) throw Object.assign(new Error("User nor a Role"), { code: "InvalidType" });
          calls.push({ op: "edit", id: target, options, type: extra?.type });
          let { allow, deny } = cache.get(target) ?? { allow: 0n, deny: 0n };
          for (const [name, value] of Object.entries(options)) {
            const flag = name === "Connect" ? CONNECT : VIEW;
            allow &= ~flag;
            deny &= ~flag;
            if (value === true) allow |= flag;
            if (value === false) deny |= flag;
          }
          real.get(id)!.overwrites.set(target, { allow, deny });
        },
        async delete(target: string) {
          calls.push({ op: "delete", id: target });
          real.get(id)!.overwrites.delete(target);
        },
      },
    };
  }

  const client = {
    guilds: {
      async fetch() {
        return {
          channels: {
            async fetch(id: string, fetchOpts?: { force?: boolean }) {
              if (!real.has(id)) {
                if (opts.throwUnknown) throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
                return null;
              }
              // Sem force, devolve o objeto que já está no cache (com o retrato da última leitura).
              if (fetchOpts?.force || !objects.has(id)) {
                const retrato = new Map([...real.get(id)!.overwrites].map(([k, v]) => [k, { ...v }]));
                objects.set(id, channelObject(id, retrato));
              }
              return objects.get(id)!;
            },
          },
          members: { fetch: async () => ({ voice: { setChannel: async () => undefined } }) },
        };
      },
    },
  } as unknown as VoiceClientLike;

  return {
    client,
    calls,
    /** O que está gravado no Discord agora, como a verdade do servidor. */
    real: () => real.get(CALL)!.overwrites,
    /** Alguém mexe na sobrescrita na mão no Discord (outro caminho que não o bot). */
    handMade: (target: string, value: Bits) => real.get(CALL)!.overwrites.set(target, value),
  };
}

const gateway = (client: VoiceClientLike) => new DiscordJsEventVoiceGateway(client, GUILD, () => CATEGORY, () => WAITING);

describe("DiscordJsEventVoiceGateway: Connect contra o estado real do Discord (TASK-111)", () => {
  it("lê o @everyone fechado e cada sobrescrita de pessoa, com o que ela tem de fato", async () => {
    const d = fakeDiscord();
    d.handMade(GUILD, { allow: 0n, deny: CONNECT });
    d.handMade("1", { allow: CONNECT, deny: 0n });
    d.handMade("2", { allow: CONNECT | VIEW, deny: 0n });
    d.handMade("3", { allow: 0n, deny: CONNECT });
    const state = await gateway(d.client).readCallConnect(CALL);
    expect(state?.everyoneLocked).toBe(true);
    expect(state?.members.get("1")).toEqual({ connectAllowed: true, connectDenied: false, hasOtherBits: false });
    expect(state?.members.get("2")).toEqual({ connectAllowed: true, connectDenied: false, hasOtherBits: true });
    expect(state?.members.get("3")).toEqual({ connectAllowed: false, connectDenied: true, hasOtherBits: false });
    expect(state?.members.has(GUILD)).toBe(false);
  });

  it("canal apagado (10003) ou que não é de voz devolve null, sem lançar", async () => {
    const missing = fakeDiscord({ throwUnknown: true });
    missing.client.guilds.fetch = (async () => ({ channels: { fetch: async () => null } })) as never;
    expect(await gateway(missing.client).readCallConnect("999")).toBeNull();
  });

  it("(defeito 1) lê o Discord, não o retrato de uma leitura anterior", async () => {
    const d = fakeDiscord();
    expect((await gateway(d.client).readCallConnect(CALL))?.everyoneLocked).toBe(false);
    d.handMade(GUILD, { allow: 0n, deny: CONNECT });
    expect((await gateway(d.client).readCallConnect(CALL))?.everyoneLocked).toBe(true);
  });

  it("(defeito 1) depois de grantConnect, a leitura seguinte vê a liberação", async () => {
    const d = fakeDiscord();
    const g = gateway(d.client);
    await g.readCallConnect(CALL);
    await g.grantConnect(CALL, "1", "motivo");
    expect((await g.readCallConnect(CALL))?.members.get("1")?.connectAllowed).toBe(true);
  });

  it("(defeito 1) grantConnect mescla com bits postos à mão depois da última leitura, sem perdê-los", async () => {
    const d = fakeDiscord({ usersCache: ["1"] });
    const g = gateway(d.client);
    await g.readCallConnect(CALL);
    d.handMade("1", { allow: VIEW, deny: 0n });
    await g.grantConnect(CALL, "1", "motivo");
    expect(d.real().get("1")).toEqual({ allow: VIEW | CONNECT, deny: 0n });
  });

  it("(defeito 1) revokeConnect com outras permissões preserva as que foram postas depois da leitura", async () => {
    const d = fakeDiscord({ usersCache: ["1"] });
    const g = gateway(d.client);
    await g.readCallConnect(CALL);
    d.handMade("1", { allow: CONNECT | VIEW, deny: 0n });
    await g.revokeConnect(CALL, "1", "motivo", true);
    expect(d.real().get("1")).toEqual({ allow: VIEW, deny: 0n });
  });

  it("(defeito 2) grantConnect e revokeConnect funcionam com pessoa fora do cache de usuários", async () => {
    const d = fakeDiscord({ usersCache: [] });
    const g = gateway(d.client);
    await g.grantConnect(CALL, "1", "motivo");
    expect(d.real().get("1")).toEqual({ allow: CONNECT, deny: 0n });
    await g.revokeConnect(CALL, "1", "motivo", false);
    expect(d.real().has("1")).toBe(false);
    await g.grantConnect(CALL, "2", "motivo");
    await g.revokeConnect(CALL, "2", "motivo", true);
    expect(d.calls.filter((c) => c.op === "edit").every((c) => c.type !== undefined)).toBe(true);
  });

  it("(defeito 2) o fake reproduz o InvalidType quando falta o tipo e a pessoa não está no cache", async () => {
    const d = fakeDiscord({ usersCache: [] });
    const channel = await (d.client as unknown as { guilds: { fetch(): Promise<{ channels: { fetch(id: string): Promise<{ permissionOverwrites: { edit(id: string, o: object): Promise<unknown> } }> } }> } })
      .guilds.fetch()
      .then((g) => g.channels.fetch(CALL));
    await expect(channel.permissionOverwrites.edit("1", { Connect: true })).rejects.toMatchObject({ code: "InvalidType" });
  });

  it("(defeito 2) o bloqueio grava @everyone como cargo e a pessoa como membro", async () => {
    const d = fakeDiscord({ usersCache: [] });
    await gateway(d.client).setChannelConnectLock(CALL, true, ["1"], [], "motivo");
    expect(d.calls.map((c) => [c.id, c.options, c.type])).toEqual([
      [GUILD, { Connect: false }, 0],
      ["1", { Connect: true }, 1],
    ]);
    expect(d.real().get(GUILD)).toEqual({ allow: 0n, deny: CONNECT });
  });

  it("(defeito 3) fechar tira a liberação do bot de quem está banido, e preserva o que foi posto à mão", async () => {
    const d = fakeDiscord({ usersCache: ["1", "8", "9"] });
    d.handMade("9", { allow: CONNECT, deny: 0n });
    d.handMade("8", { allow: CONNECT | VIEW, deny: 0n });
    await gateway(d.client).setChannelConnectLock(CALL, true, ["1"], ["9", "8"], "motivo");
    expect(d.real().has("9")).toBe(false);
    expect(d.real().get("8")).toEqual({ allow: VIEW, deny: 0n });
    expect(d.real().get("1")).toEqual({ allow: CONNECT, deny: 0n });
  });

  it("(defeito 3) abrir apaga o @everyone e a liberação do bot de cada inscrito, banido ou não", async () => {
    const d = fakeDiscord({ usersCache: ["1", "9", "5"] });
    d.handMade(GUILD, { allow: 0n, deny: CONNECT });
    d.handMade("1", { allow: CONNECT, deny: 0n });
    d.handMade("9", { allow: CONNECT | VIEW, deny: 0n });
    d.handMade("5", { allow: 0n, deny: CONNECT });
    d.handMade("7", { allow: CONNECT, deny: 0n });
    await gateway(d.client).setChannelConnectLock(CALL, false, [], ["1", "9", "5"], "motivo");
    expect(d.real().has(GUILD)).toBe(false);
    expect(d.real().has("1")).toBe(false);
    // Outras permissões postas à mão são preservadas, a liberação do bot sai.
    expect(d.real().get("9")).toEqual({ allow: VIEW, deny: 0n });
    // Negação posta à mão não é mexida, mesmo na lista de inscritos.
    expect(d.real().get("5")).toEqual({ allow: 0n, deny: CONNECT });
    // Quem não está na lista de inscritos ativos não é tocado.
    expect(d.real().get("7")).toEqual({ allow: CONNECT, deny: 0n });
  });

  it("(defeito 3) abrir mantém @everyone com outras permissões e só tira Connect", async () => {
    const d = fakeDiscord({ usersCache: [] });
    d.handMade(GUILD, { allow: VIEW, deny: CONNECT });
    await gateway(d.client).setChannelConnectLock(CALL, false, [], [], "motivo");
    expect(d.real().get(GUILD)).toEqual({ allow: VIEW, deny: 0n });
  });

  it("(defeito 3) abrir com a call já aberta não faz nenhuma escrita", async () => {
    const d = fakeDiscord({ usersCache: ["1"] });
    d.handMade("1", { allow: CONNECT, deny: 0n });
    await gateway(d.client).setChannelConnectLock(CALL, false, [], [], "motivo");
    expect(d.calls.filter((c) => c.op === "edit" || c.op === "delete")).toEqual([]);
  });
});
