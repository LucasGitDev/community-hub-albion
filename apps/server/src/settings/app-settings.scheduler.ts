import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Routine } from "../scheduling/routine.js";
import { AppSettingsService } from "./app-settings.service.js";

export const APP_SETTINGS_ROUTINE = "app-settings-reload";
export const APP_SETTINGS_INTERVAL_MS = 60 * 1000;
export const APP_SETTINGS_TIMING = Symbol("APP_SETTINGS_TIMING");

/** Recarrega o retrato do banco a cada minuto (TASK-122, decisão 2). Mesma `Routine` das demais rotinas. */
@Injectable()
export class AppSettingsScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly routine: Routine;

  constructor(
    @Inject(AppSettingsService) private readonly service: AppSettingsService,
    @Inject(APP_SETTINGS_TIMING) private readonly timing: { intervalMs: number },
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(APP_SETTINGS_ROUTINE, registry, new Logger("AppSettings"));
  }

  onApplicationBootstrap(): void {
    this.routine.start(this.timing.intervalMs, () => this.service.reload());
  }

  stop(): void {
    this.routine.stop();
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  tick(): Promise<unknown> {
    return this.routine.run(() => this.service.reload());
  }
}
