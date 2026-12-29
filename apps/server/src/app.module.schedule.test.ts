import "reflect-metadata";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { parseEnv } from "./config/env.js";
import { EVENT_SIGNUPS_CLOSE_ROUTINE } from "./events/events-signups-close.service.js";
import { APP_SETTINGS_ROUTINE } from "./settings/app-settings.scheduler.js";

/**
 * Quais rotinas o agendador tem registradas com o bot desligado (AC#5). O fechamento de inscrições e a recarga
 * de configurações (TASK-122) entram: o batimento de voz e a limpeza dependem do bot, como antes da TASK-102. Nenhum banco é tocado,
 * porque `init` só dispara os hooks de bootstrap e o pool do Postgres conecta sob demanda.
 */
describe("rotinas registradas no agendador do Nest (TASK-102)", () => {
  it("com bot desligado, só events-signups-close e a recarga de configurações ficam registradas, e saem no close", async () => {
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: "postgres://albion:albion@127.0.0.1:1/naoexiste",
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

    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const registry = moduleRef.get(SchedulerRegistry);

    expect(registry.getIntervals().sort()).toEqual([APP_SETTINGS_ROUTINE, EVENT_SIGNUPS_CLOSE_ROUTINE].sort());

    await app.close();
    expect(registry.getIntervals()).toEqual([]);
  });
});
