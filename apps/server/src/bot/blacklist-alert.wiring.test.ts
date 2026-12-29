import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { parseEnv, type Env } from "../config/env.js";
import { BLACKLIST_ALERT_GATEWAY, DiscordJsBlacklistAlertGateway } from "./blacklist-alert.gateway.js";
import { BlacklistAlertService } from "./blacklist-alert.service.js";
import { BlacklistJoinListener } from "./blacklist-join.listener.js";

/** Env com o bot ligado, como nos testes de fiação do mural. */
function envComBot(): Env {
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
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.env;
}

/**
 * Fiação do aviso da blacklist (TASK-114.04, BL5): com o bot ligado, o serviço recebe o gateway do Discord (canal da
 * staff) e o listener de entrada existe. Um provider não exportado ou não registrado faria o aviso sumir sem erro.
 */
describe("fiação do aviso da blacklist à staff (TASK-114.04)", () => {
  it("bot ligado: o aviso usa o gateway do Discord e o listener de entrada está montado", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(envComBot(), { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      expect(moduleRef.get(BLACKLIST_ALERT_GATEWAY, { strict: false })).toBeInstanceOf(DiscordJsBlacklistAlertGateway);
      expect(moduleRef.get(BlacklistAlertService, { strict: false })).toBeInstanceOf(BlacklistAlertService);
      expect(moduleRef.get(BlacklistJoinListener, { strict: false })).toBeInstanceOf(BlacklistJoinListener);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
