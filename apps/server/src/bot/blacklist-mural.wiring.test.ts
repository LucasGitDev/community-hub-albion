import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { BLACKLIST_MURAL } from "../blacklist/blacklist-mural.token.js";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { BlacklistController } from "../admin/blacklist.controller.js";
import { parseEnv, type Env } from "../config/env.js";
import { BlacklistMuralService } from "./blacklist-mural.service.js";
import { DiscordJsBlacklistMuralGateway, MURAL_CHANNEL_GATEWAY } from "./blacklist-mural.gateway.js";

/** Env com o bot ligado. O canal do mural entra ou não, conforme o teste. */
function envComBot(canal?: string): Env {
  const parsed = parseEnv({
    DISCORD_TOKEN: "a.b.c",
    GUILD_ID: "123456789012345678",
    DATABASE_URL: "postgres://albion:albion@127.0.0.1:1/unused",
    NODE_ENV: "test",
    DISCORD_CLIENT_ID: "223456789012345678",
    DISCORD_CLIENT_SECRET: "secret",
    DISCORD_MEMBER_ROLE_ID: "323456789012345678",
    DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
    DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
    DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
    DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
    PUBLIC_URL: "http://localhost:3000",
    DISCORD_BLACKLIST_CHANNEL_ID: canal,
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.env;
}

/**
 * Fiação do mural (TASK-114.03, BL6): a porta de situação chega à rota da staff com o serviço real quando o bot liga,
 * e com a implementação `off` quando não liga. Um provider não exportado viraria `null` em silêncio, como já aconteceu
 * com o gateway do banimento; este teste trava isso.
 */
describe("fiação do mural da blacklist (TASK-114.03)", () => {
  it("bot ligado: o token é o serviço real, com o gateway do Discord e o mesmo BlacklistService da API (canal vem de Configurações, sem banco aqui: off)", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(envComBot("834567890123456789"), { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      const mural = moduleRef.get(BLACKLIST_MURAL, { strict: false });
      expect(mural).toBeInstanceOf(BlacklistMuralService);
      // O canal vem de Configurações (TASK-122) e este teste não tem banco: sem valor, o mural fica desligado com a frase.
      expect(mural.status()).toEqual({ state: "off", reason: "Escolha o canal do mural em Configurações." });
      const inner = mural as unknown as { gateway: unknown; blacklist: unknown };
      expect(inner.gateway).toBeInstanceOf(DiscordJsBlacklistMuralGateway);
      expect(inner.blacklist).toBe(moduleRef.get(BlacklistService, { strict: false }));
      expect(moduleRef.get(MURAL_CHANNEL_GATEWAY, { strict: false })).toBeInstanceOf(DiscordJsBlacklistMuralGateway);
      const controller = moduleRef.get(BlacklistController, { strict: false }) as unknown as { mural: unknown };
      expect(controller.mural).toBe(mural);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  it("bot ligado sem canal: o serviço existe, responde off com o motivo e não assina nada", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(envComBot(), { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      const mural = moduleRef.get(BLACKLIST_MURAL, { strict: false });
      expect(mural).toBeInstanceOf(BlacklistMuralService);
      expect(mural.status()).toMatchObject({ state: "off", reason: expect.stringContaining("canal") });
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  it("bot desligado: a porta sai como off com o motivo do bot, e a rota continua recebendo a porta", async () => {
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: "postgres://albion:albion@127.0.0.1:1/unused",
      NODE_ENV: "test",
      DISCORD_BOT_ENABLED: "false",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      PUBLIC_URL: "http://localhost:3000",
      DISCORD_BLACKLIST_CHANNEL_ID: "834567890123456789",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] }).compile();
    try {
      const mural = moduleRef.get(BLACKLIST_MURAL, { strict: false });
      expect(mural.status()).toMatchObject({ state: "off", reason: expect.stringContaining("bot") });
      const controller = moduleRef.get(BlacklistController, { strict: false }) as unknown as { mural: unknown };
      expect(controller.mural).toBe(mural);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
