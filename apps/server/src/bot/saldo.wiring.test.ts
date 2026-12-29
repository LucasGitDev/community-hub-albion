import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { parseEnv, type Env } from "../config/env.js";
import { SALDO_PUBLIC_URL, SaldoCommand } from "./saldo.command.js";

/** Env com o bot ligado, como nos outros testes de fiação. */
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
 * Fiação do `/saldo` (TASK-107): com o bot ligado, o comando existe e recebe as leituras da carteira e o link do
 * painel. Um provider não registrado faria o comando sumir do Discord sem erro no boot.
 */
describe("fiação do /saldo (TASK-107)", () => {
  it("bot ligado: o comando está montado e recebe o link do painel", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(envComBot(), { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      expect(moduleRef.get(SaldoCommand, { strict: false })).toBeInstanceOf(SaldoCommand);
      expect(moduleRef.get(SALDO_PUBLIC_URL, { strict: false })).toBe("http://localhost:3000");
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
