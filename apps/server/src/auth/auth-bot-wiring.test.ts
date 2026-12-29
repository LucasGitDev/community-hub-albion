import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { DiscordJsGuildGateway } from "../bot/discord-guild.gateway.js";
import { EventCallLockService } from "../bot/event-call-lock.service.js";
import { BanRoleRemovalService } from "../members/ban-role-removal.service.js";
import { MemberBanService } from "../members/member-ban.service.js";
import { parseEnv } from "../config/env.js";
import { NickSyncRetryService } from "../bot/nick-sync-retry.service.js";
import { NICK_SYNC_RETRIER } from "../members/nick-sync-retrier.token.js";
import { StaffNickSyncController } from "../members/staff-nick-sync.controller.js";
import { NickCorrectionService } from "../members/nick-correction.service.js";
import { DiscordNickSync } from "../bot/discord-nick-sync.js";
import { NickRecheckScheduler } from "../members/nick-recheck.scheduler.js";
import { NickRecheckService } from "../members/nick-recheck.service.js";

/**
 * Trava a fiação real entre o banimento (AuthModule) e a porta do Discord (BotModule), com o AppModule de verdade
 * e `bot: true`. `compile()` monta o grafo de injeção sem rodar o bootstrap (o login do Discord acontece depois),
 * então não há conexão com o Discord. Se o gateway voltar a ficar escondido, o serviço de remoção recebe `null` e o
 * banimento responderia "bot desligado" em produção sem erro nenhum: este teste pega isso.
 */
describe("AppModule com bot ligado: banimento recebe a porta do Discord e o gancho da call (TASK-113, TASK-111)", () => {
  it("o serviço de remoção de cargos recebe o DiscordJsGuildGateway, não null", async () => {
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      const roles = moduleRef.get(BanRoleRemovalService, { strict: false });
      expect((roles as unknown as { gateway: unknown }).gateway).toBeInstanceOf(DiscordJsGuildGateway);
      // TASK-111: o gancho da call fechada é opcional; sem esta prova ele poderia ficar mudo em produção.
      const bans = moduleRef.get(MemberBanService, { strict: false });
      expect((bans as unknown as { access: unknown }).access).toBeInstanceOf(EventCallLockService);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  it("a rota de não aplicado no Discord recebe o serviço real de nova tentativa, não null (TASK-106)", async () => {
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      // Sem essa prova, a injeção opcional ficaria nula em silêncio e a tela receberia "bot desligado" com o bot ligado.
      expect(moduleRef.get(NICK_SYNC_RETRIER, { strict: false })).toBeInstanceOf(NickSyncRetryService);
      const controller = moduleRef.get(StaffNickSyncController, { strict: false }) as unknown as { retrier: unknown };
      expect(controller.retrier).toBeInstanceOf(NickSyncRetryService);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  it("a correção de grafia recebe o DiscordNickSync, não null: sem isso o apelido nunca seria corrigido no Discord (TASK-118, item 5)", async () => {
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: true })] }).compile();
    try {
      const correction = moduleRef.get(NickCorrectionService, { strict: false }) as unknown as { sync: unknown };
      expect(correction.sync).toBeInstanceOf(DiscordNickSync);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  it("a passada diária de conferência do nick sobe com o bot e recebe o serviço real (TASK-118, item 6)", async () => {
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: true })] }).compile();
    try {
      const scheduler = moduleRef.get(NickRecheckScheduler, { strict: false }) as unknown as { recheck: unknown };
      expect(scheduler.recheck).toBeInstanceOf(NickRecheckService);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
