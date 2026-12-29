import { type DynamicModule, type INestApplication, Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import type { Env } from "./config/env.js";
import { AuthModule } from "./auth/auth.module.js";
import type { ApplicationFlagsReader } from "./bot/bot-intents.js";
import { BotModule } from "./bot/bot.module.js";
import { BlacklistModule, BlacklistMuralOffModule } from "./blacklist/blacklist.module.js";
import { CleanupModule } from "./cleanup/cleanup.module.js";
import { NickRecheckModule } from "./members/nick-recheck.module.js";
import { DbModule } from "./db/db.module.js";
import { EconomyModule } from "./economy/economy.module.js";
import { EventsModule } from "./events/events.module.js";
import { HealthController } from "./health/health.controller.js";
import { VersionController } from "./health/version.controller.js";
import { MaintenanceModule } from "./maintenance/maintenance.module.js";
import { MembersModule } from "./members/members.module.js";
import type { MemberImporter } from "./members/member-importer.token.js";
import type { EventSummoner } from "./events/event-summoner.token.js";
import { NickModule } from "./nick/nick.module.js";
import { ShopModule } from "./shop/shop.module.js";
import { TemplatesModule } from "./templates/templates.module.js";
import type { TimelinePublisher } from "./domain/timeline.js";
import type { DiscordGuildGateway } from "./bot/discord-guild.gateway.js";
import { TimelineModule } from "./timeline/timeline.module.js";
import { SettingsModule, settingsSeedFromEnv } from "./settings/settings.module.js";
import type { SettingsDiscord } from "./settings/settings-discord.js";
import type { MemberNotifier } from "./domain/member-notice.js";
import { MemberNotifierModule } from "./notifications/member-notifier.module.js";
import { MemberNotificationsModule } from "./notifications/member-notifications.module.js";
import { WithdrawalStaleModule } from "./economy/withdrawal-stale.module.js";
import { AllExceptionsFilter } from "./observability/all-exceptions.filter.js";
import { requestLogging } from "./observability/request-logging.middleware.js";
import { serveSpa } from "./web/spa.js";

/** Tudo da API fica sob /api; a raiz é da SPA (web/spa.ts). */
export const API_PREFIX = "api";

export interface AppModuleOptions {
  /** false sobe só a API (testes HTTP sem conectar ao Discord). */
  bot: boolean;
  /** Dublê do import de membros (TASK-043): só testes passam, para exercitar o endpoint sem bot. */
  memberImporter?: MemberImporter;
  /** Dublê do chamado de quem não entrou na call (TASK-087): testa o endpoint do painel sem Discord. */
  summoner?: EventSummoner;
  /** Dublê da timeline (TASK-076): testes de integração passam um `FakeTimelinePublisher` para afirmar o que foi publicado. */
  timeline?: TimelinePublisher;
  /** Dublê do aviso no privado (TASK-109): testes de saque e loja afirmam o aviso sem Discord. */
  memberNotifier?: MemberNotifier;
  /** Dublê do Discord para a remoção de cargos do banimento (TASK-113): sem ele, o banimento responde "bot desligado". */
  discordGuild?: DiscordGuildGateway;
  /** Dublê da leitura das permissões do bot no portal (TASK-120): teste com o bot ligado passa um para não ir à rede. */
  readApplicationFlags?: ApplicationFlagsReader;
  /** Dublê do Discord para Configurações (TASK-122): testes sem bot conferem a escolha e o seletor. */
  settingsDiscord?: SettingsDiscord;
}

@Module({})
export class AppModule {
  static register(env: Env, options: AppModuleOptions = { bot: true }): DynamicModule {
    return {
      module: AppModule,
      imports: [ScheduleModule.forRoot(), DbModule.register(env.DATABASE_URL), SettingsModule.register(env, settingsSeedFromEnv(env), { discord: options.bot ? undefined : options.settingsDiscord }), TimelineModule.register({ bot: options.bot, publisher: options.timeline }), MemberNotifierModule.register({ bot: options.bot, publicUrl: env.PUBLIC_URL ?? null, notifier: options.memberNotifier }), MemberNotificationsModule.register(env), BlacklistModule, ...(options.bot ? [] : [BlacklistMuralOffModule]), EconomyModule.register(env), AuthModule.register(env, options.memberImporter, options.discordGuild), NickModule.register(env), MembersModule.register(env), TemplatesModule.register(env), EventsModule.register(env, options.summoner), ShopModule.register(env), ...(options.bot ? [BotModule.register(env, { readApplicationFlags: options.readApplicationFlags }), CleanupModule.register(), NickRecheckModule.register(), WithdrawalStaleModule.register({ publicUrl: env.PUBLIC_URL ?? null })] : []), ...maintenance(env)],
      controllers: [HealthController, VersionController],
    };
  }
}

/** Namespace de manutenção só entra na aplicação com MAINTENANCE_TOKEN configurado (TASK-048, AC#5). */
function maintenance(env: Env): DynamicModule[] {
  const module = MaintenanceModule.register(env);
  return module ? [module] : [];
}

export function configureApp(app: INestApplication, options: { webDistDir?: string } = {}): INestApplication {
  app.use(requestLogging());
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalFilters(new AllExceptionsFilter());
  if (options.webDistDir) serveSpa(app, options.webDistDir);
  app.enableShutdownHooks();
  return app;
}
