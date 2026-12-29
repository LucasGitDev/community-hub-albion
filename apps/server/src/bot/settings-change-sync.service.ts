import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { AppSettingsService } from "../settings/app-settings.service.js";
import { BlacklistMuralService } from "./blacklist-mural.service.js";
import { EventEmbedService } from "./event-embed.service.js";

/**
 * Trocar o canal do mural ou o de eventos em Configurações refaz as mensagens na hora, sem esperar a rotina
 * (TASK-122, item 4). Só agenda: o ouvinte volta antes de qualquer chamada ao Discord, e falha vira log.
 */
@Injectable()
export class SettingsChangeSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("Settings");
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly settings: AppSettingsService,
    private readonly events: EventEmbedService,
    private readonly mural: BlacklistMuralService,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.settings.onChange((key) => {
      if (key === "DISCORD_EVENTS_CHANNEL_ID") {
        this.events.syncOpenEvents().catch((error: unknown) => this.logger.error(`Canal de eventos trocado: falha ao refazer as mensagens (${error instanceof Error ? error.message : String(error)}).`));
      }
      if (key === "DISCORD_BLACKLIST_CHANNEL_ID") {
        void this.mural.request();
      }
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
