import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { type DbHandle, listAppSettingRows, seedAppSettingIfAbsent, setAppSetting } from "@albion-hub/db";
import { ALBION_REGIONS, APP_SETTINGS, type AlbionRegion, type AppSettingDefinition, type AppSettingKey, appSettingDefinition, isValidAppSettingFormat } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { ListenerSet, type Listener } from "../members/listener-set.js";

/** Região do Albion vinda de Configurações: qualquer outro valor vira "desligada" (null). */
export function albionRegionOf(value: string | null): AlbionRegion | null {
  return value !== null && (ALBION_REGIONS as readonly string[]).includes(value) ? (value as AlbionRegion) : null;
}

/** Quantas leituras o `reload` tenta quando o banco muda no meio. Passou disso, fica o retrato e a próxima passada tenta. */
const RELOAD_ATTEMPTS = 3;

/** Valores que a env trazia no boot (semente). Chaves sem valor não geram linha. */
export const APP_SETTINGS_SEED = Symbol("APP_SETTINGS_SEED");
export type AppSettingsSeed = Partial<Record<AppSettingKey, string | undefined>>;

export interface AppSettingsUpdate {
  definition: AppSettingDefinition;
  previous: string | null;
  current: string | null;
  changed: boolean;
}

/**
 * Retrato em memória das configurações de funcionamento (TASK-122). Quem usa lê `get(key)` na hora do uso,
 * síncrono; nunca guarda o valor no construtor. Carregado no boot antes do bot; a rotina recarrega do banco
 * a cada minuto, para duas instâncias durante o deploy convergirem.
 */
@Injectable()
export class AppSettingsService implements OnModuleInit {
  private readonly logger = new Logger("AppSettings");
  private snapshot = new Map<string, string | null>();
  private seeded = new Set<string>();
  private readonly changes: ListenerSet<AppSettingKey>;
  /** Quantas gravações pelo `update` já aconteceram. `reload` compara antes e depois da leitura (TASK-122, item 2). */
  private writes = 0;

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(APP_SETTINGS_SEED) private readonly seed: AppSettingsSeed,
  ) {
    this.changes = new ListenerSet<AppSettingKey>(this.logger, "Ouvinte de configurações");
  }

  /**
   * Gancho pós-commit: recebe a chave de cada valor que mudou (TASK-122, item 4). Quem ouve só agenda o que
   * precisa (ex.: refazer a mensagem no canal novo) e volta na hora; não espera o Discord.
   */
  onChange(listener: Listener<AppSettingKey>): () => void {
    return this.changes.add(listener);
  }

  /** Carrega antes do bot: o Nest chama `onModuleInit` antes do login do Discord. */
  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** Leitura síncrona do retrato. Sem linha no banco = null (desligado / a configurar). */
  get(key: AppSettingKey): string | null {
    return this.snapshot.get(key) ?? null;
  }

  /**
   * Semente + leitura. Para cada chave SEM linha, grava o valor da env (se houver e for válido). Depois disso
   * a env é ignorada. Nunca lança: banco fora do ar no boot vira aviso, e a rotina tenta de novo.
   */
  async reload(): Promise<void> {
    try {
      await this.fillFromEnv();
      for (let attempt = 0; attempt < RELOAD_ATTEMPTS; attempt++) {
        const writesBefore = this.writes;
        const rows = await listAppSettingRows(this.handle.db);
        // Gravação que terminou durante a leitura: as linhas lidas podem ser de antes dela. Relê.
        if (this.writes !== writesBefore) continue;
        // Sem await entre a conferência e a troca: o `update` não se intercala aqui.
        const next = new Map<string, string | null>();
        for (const row of rows) next.set(row.key, row.value);
        this.snapshot = next;
        return;
      }
      this.logger.warn("Configurações: gravações seguidas durante a leitura. Mantenho o retrato atual; a próxima passada confere de novo.");
    } catch (error) {
      this.logger.warn(`Configurações: não consegui ler o banco (${error instanceof Error ? error.message : String(error)}). Tento de novo na próxima passada.`);
    }
  }

  /** Grava uma configuração (depois do commit o retrato é atualizado). O formato é conferido aqui. */
  async update(key: AppSettingKey, value: string | null, updatedBy: string): Promise<AppSettingsUpdate> {
    const definition = appSettingDefinition(key);
    if (!definition) throw new Error(`Configuração desconhecida: ${key}`);
    if (value !== null && !isValidAppSettingFormat(definition.type, value)) throw new Error(`Formato inválido para ${key}`);
    const result = await setAppSetting(this.handle.db, { key, value, updatedBy });
    // Contador e retrato no mesmo bloco síncrono, logo após o commit.
    this.writes++;
    this.snapshot.set(key, result.current);
    if (result.changed) await this.changes.emit(key, key);
    return { definition, previous: result.previous, current: result.current, changed: result.changed };
  }

  /** Linhas atuais para a tela (todas as chaves do catálogo, com ou sem valor). */
  view(): Array<{ key: AppSettingKey; value: string | null; configured: boolean }> {
    return APP_SETTINGS.map((definition) => {
      const value = this.get(definition.key);
      return { key: definition.key, value, configured: value !== null };
    });
  }

  private async fillFromEnv(): Promise<void> {
    for (const definition of APP_SETTINGS) {
      if (this.seeded.has(definition.key)) continue;
      const raw = this.seed[definition.key]?.trim();
      if (!raw) {
        this.seeded.add(definition.key);
        continue;
      }
      if (!isValidAppSettingFormat(definition.type, raw)) {
        this.logger.warn(`Configuração ${definition.key} da env ignorada: formato inválido. Escolha o valor no painel.`);
        this.seeded.add(definition.key);
        continue;
      }
      await seedAppSettingIfAbsent(this.handle.db, definition.key, raw);
      this.seeded.add(definition.key);
    }
  }
}
