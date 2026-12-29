import "reflect-metadata";
import { IntentsBitField } from "discord.js";
import { NECORD_MODULE_OPTIONS } from "necord";
import { describe, expect, it } from "vitest";
import type { Env } from "../config/env.js";
import { BotModule } from "./bot.module.js";
import { DiscordJsWelcomeGateway, WELCOME_GATEWAY, WELCOME_PUBLIC_URL } from "./welcome-dm.gateway.js";
import { WelcomeInteractions } from "./welcome-dm.interactions.js";
import { WelcomeListener } from "./welcome-dm.listener.js";

const GUILD = "123456789012345678";

const env = {
  DISCORD_TOKEN: "a.b.c",
  GUILD_ID: GUILD,
  DISCORD_MEMBER_ROLE_ID: "323456789012345678",
  DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
  DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
  DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
  DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
  DISCORD_BUFFUNFA_EMOJI_ID: undefined,
  BUFFUNFA_EMOJI_FILE: undefined,
  PUBLIC_URL: "http://localhost:3000",
} as unknown as Env;

/** Opções que o NecordModule.forRootAsync entrega ao Client: a fábrica é a que lê as flags no boot. */
async function necordOptionsWith(readApplicationFlags: (token: string) => Promise<number>) {
  const dynamic = BotModule.register(env, { readApplicationFlags });
  const necord = dynamic.imports?.find((item) => typeof item === "object" && item !== null && "module" in item && (item as { module: { name: string } }).module.name === "NecordModule");
  const provider = (necord as { providers: { provide: unknown; useFactory?: () => Promise<{ intents: number[]; token: string }> }[] }).providers.find((p) => p.provide === NECORD_MODULE_OPTIONS);
  if (!provider?.useFactory) throw new Error("opções do Necord não encontradas");
  return provider.useFactory();
}

describe("BotModule: intent de membros no boot (TASK-120, NJ5)", () => {
  it("permissão ligada no portal: o Client sobe com GuildMembers", async () => {
    const options = await necordOptionsWith(async () => 1 << 14);
    expect(options.intents).toContain(IntentsBitField.Flags.GuildMembers);
    expect(options.intents).toContain(IntentsBitField.Flags.GuildVoiceStates);
    expect(options.token).toBe("a.b.c");
  });

  it("fiação das boas-vindas (TASK-120): listener, botão, gateway e URL pública entram no módulo", () => {
    const providers = BotModule.register(env, { readApplicationFlags: async () => 0 }).providers ?? [];
    expect(providers).toContain(WelcomeListener);
    expect(providers).toContain(WelcomeInteractions);
    expect(providers).toContainEqual({ provide: WELCOME_GATEWAY, useClass: DiscordJsWelcomeGateway });
    expect(providers).toContainEqual({ provide: WELCOME_PUBLIC_URL, useValue: "http://localhost:3000" });
  });

  it("permissão desligada: o Client sobe sem GuildMembers, como antes", async () => {
    const options = await necordOptionsWith(async () => 0);
    expect(options.intents).not.toContain(IntentsBitField.Flags.GuildMembers);
    expect(options.intents).toContain(IntentsBitField.Flags.Guilds);
  });
});
