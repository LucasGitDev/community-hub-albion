import { IntentsBitField } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveGatewayIntents, APPLICATION_READ_TIMEOUT_MS } from "./bot-intents.js";

const TOKEN = "MTIzNDU2.SEGREDO-DO-TOKEN.xyz";
const GUILDS = IntentsBitField.Flags.Guilds;
const VOICE = IntentsBitField.Flags.GuildVoiceStates;
const MEMBERS = IntentsBitField.Flags.GuildMembers;

function logger() {
  return { warn: vi.fn<(message: string) => void>() };
}

describe("intents do gateway com a permissão de membros (TASK-120, NJ5)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("com a permissão ligada, pede GuildMembers junto com os intents de sempre", async () => {
    const log = logger();
    const intents = await resolveGatewayIntents({ token: TOKEN, readFlags: async () => 1 << 14, logger: log });
    expect(intents).toEqual([GUILDS, VOICE, MEMBERS]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("com a permissão desligada, sobe como antes e avisa o que ligar", async () => {
    const log = logger();
    const intents = await resolveGatewayIntents({ token: TOKEN, readFlags: async () => 0, logger: log });
    expect(intents).toEqual([GUILDS, VOICE]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toContain("Server Members Intent não está ligada");
  });

  it("se a consulta falha, sobe sem o intent e avisa, sem vazar o token", async () => {
    const log = logger();
    const intents = await resolveGatewayIntents({
      token: TOKEN,
      readFlags: async () => {
        throw new Error(`401 Unauthorized ${TOKEN}`);
      },
      logger: log,
    });
    expect(intents).toEqual([GUILDS, VOICE]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toContain("não consegui ler as permissões");
    expect(log.warn.mock.calls.flat().join("\n")).not.toContain(TOKEN);
  });

  it("a consulta tem prazo de 5 s: passou disso, conta como falha e sobe sem o intent", async () => {
    vi.useFakeTimers();
    const log = logger();
    const pending = resolveGatewayIntents({ token: TOKEN, readFlags: () => new Promise<number>(() => undefined), logger: log });
    await vi.advanceTimersByTimeAsync(APPLICATION_READ_TIMEOUT_MS);
    expect(await pending).toEqual([GUILDS, VOICE]);
    expect(APPLICATION_READ_TIMEOUT_MS).toBe(5_000);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
