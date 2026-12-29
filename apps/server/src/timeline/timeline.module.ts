import { type DynamicModule, Logger, Module, type Provider } from "@nestjs/common";
import { Client } from "discord.js";
import { AppSettingsService } from "../settings/app-settings.service.js";
import { TIMELINE_PUBLISHER, type TimelineEntry, type TimelinePublisher } from "../domain/timeline.js";
import { DiscordTimelinePublisher, type TimelineClientLike } from "./discord-timeline.publisher.js";
import { NoopTimelinePublisher } from "./noop-timeline.publisher.js";

export interface TimelineModuleOptions {
  /** Sem bot não há cliente do Discord: a timeline fica desligada. */
  bot: boolean;
  /** Dublê para testes de integração (ex.: `FakeTimelinePublisher`) — substitui qualquer implementação. */
  publisher?: TimelinePublisher;
}

/**
 * Cinto de segurança do contrato (T6): qualquer implementação que um dia lance (inclusive a futura
 * gravação em banco) vira log aqui, e a operação que publicou segue.
 */
export function guardTimeline(inner: TimelinePublisher, logger: Pick<Logger, "warn"> = new Logger("Timeline")): TimelinePublisher {
  return {
    publish(entry: TimelineEntry): void {
      try {
        inner.publish(entry);
      } catch (error) {
        try {
          logger.warn(`Timeline: publicação falhou e foi ignorada (${error instanceof Error ? error.message : String(error)})`);
        } catch {
          // nada: a timeline nunca derruba a operação
        }
      }
    },
  };
}

/**
 * `TIMELINE_PUBLISHER` global e sempre presente (TASK-076). Com o bot ligado, é o Discord, e o canal sai de
 * Configurações a cada envio (TASK-122): ligar ou desligar no painel vale sem reiniciar. Sem bot, no-op (T6).
 */
@Module({})
export class TimelineModule {
  static register(options: TimelineModuleOptions): DynamicModule {
    return { module: TimelineModule, global: true, providers: [timelineProvider(options)], exports: [TIMELINE_PUBLISHER] };
  }
}

function timelineProvider(options: TimelineModuleOptions): Provider {
  const logger = new Logger("Timeline");
  if (options.publisher) return { provide: TIMELINE_PUBLISHER, useValue: guardTimeline(options.publisher, logger) };
  if (!options.bot) {
    return {
      provide: TIMELINE_PUBLISHER,
      useFactory: () => {
        logger.log("Timeline desligada: bot do Discord desativado");
        return new NoopTimelinePublisher();
      },
    };
  }
  return {
    provide: TIMELINE_PUBLISHER,
    useFactory: (client: TimelineClientLike, settings: AppSettingsService) => {
      logger.log("Timeline pronta: canal escolhido em Configurações");
      return guardTimeline(new DiscordTimelinePublisher(client, () => settings.get("DISCORD_TIMELINE_CHANNEL_ID"), logger), logger);
    },
    inject: [Client, AppSettingsService],
  };
}
