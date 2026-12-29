import type { SettingItemInspection } from "../domain/app-setting-check.js";

export const SETTINGS_DISCORD = Symbol("SETTINGS_DISCORD");

/** Lista da guild para o seletor da tela (TASK-122, item 6). Nome e id; só o que pode ser escolhido. */
export interface SettingsCatalogItem {
  id: string;
  name: string;
}

export interface SettingsCatalog {
  textChannels: SettingsCatalogItem[];
  voiceChannels: SettingsCatalogItem[];
  categories: SettingsCatalogItem[];
  roles: SettingsCatalogItem[];
  emojis: SettingsCatalogItem[];
}

/**
 * Porta do Discord para Configurações (TASK-122). Só leitura da guild pela conexão do bot; cada chamada tem prazo.
 * Ausente (bot desligado) ou falha de rede: `catalog` devolve null e `inspect` devolve undefined.
 */
export interface SettingsDiscord {
  /** Lista para o seletor, ou null se não dá para ler agora. */
  catalog(): Promise<SettingsCatalog | null>;
  /** O que o Discord diz sobre o id: null = não existe nesta guild; undefined = não deu para conferir. */
  inspect(id: string): Promise<SettingItemInspection | null | undefined>;
}
