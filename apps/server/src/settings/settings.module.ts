import { type DynamicModule, type FactoryProvider, Global, Module } from "@nestjs/common";
import { APP_SETTING_KEYS, type AppSettingKey } from "@albion-hub/shared";
import { APP_SETTINGS_SEED, AppSettingsService, type AppSettingsSeed } from "./app-settings.service.js";
import { APP_SETTINGS_INTERVAL_MS, APP_SETTINGS_TIMING, AppSettingsScheduler } from "./app-settings.scheduler.js";

/**
 * Configurações de funcionamento (TASK-122). Global: canal, cargo e região são lidos por bot, timeline,
 * avisos e painel. O `AppSettingsService` é criado e carregado antes de qualquer consumidor.
 */
@Global()
@Module({})
export class SettingsModule {
  static register(seed: AppSettingsSeed, options: { intervalMs?: number } = {}): DynamicModule {
    return {
      module: SettingsModule,
      providers: [
        { provide: APP_SETTINGS_SEED, useValue: seed },
        { provide: APP_SETTINGS_TIMING, useValue: { intervalMs: options.intervalMs ?? APP_SETTINGS_INTERVAL_MS } },
        AppSettingsService,
        AppSettingsScheduler,
      ],
      exports: [AppSettingsService, APP_SETTINGS_SEED],
    };
  }
}

/**
 * Porta `() => string | null` para um token que antes recebia o id da env. Quem recebe lê na hora do uso,
 * então mudar a configuração no painel vale sem reiniciar.
 */
export function settingPort(token: symbol, key: AppSettingKey): FactoryProvider<() => string | null> {
  return { provide: token, useFactory: (service: AppSettingsService) => () => service.get(key), inject: [AppSettingsService] };
}

/** Semente do primeiro boot: o valor que a env trazia para cada configuração do catálogo (vazio = sem semente). */
export function settingsSeedFromEnv(env: Partial<Record<AppSettingKey, string | undefined>>): AppSettingsSeed {
  return Object.fromEntries(APP_SETTING_KEYS.map((key) => [key, env[key]])) as AppSettingsSeed;
}
