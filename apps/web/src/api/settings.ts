import type { AppSettingType } from "@albion-hub/shared";
import { api } from "./http";

/** Configurações de funcionamento (TASK-122). Espelha a API `/api/admin/settings`; só admin enxerga. */
export type SettingState = "configured" | "off" | "attention";
export type SettingSection = "channels" | "voice" | "members" | "albion";

export interface SettingRow {
  key: string;
  label: string;
  help: string;
  type: AppSettingType;
  section: SettingSection;
  required: boolean;
  value: string | null;
  state: SettingState;
}

export interface SettingItem {
  id: string;
  name: string;
}

export interface SettingsOptions {
  available: boolean;
  textChannels?: SettingItem[];
  voiceChannels?: SettingItem[];
  categories?: SettingItem[];
  roles?: SettingItem[];
  emojis?: SettingItem[];
}

export interface SettingSaveResult {
  setting: SettingRow;
  changed: boolean;
  warnings: string[];
}

export const listSettings = () => api<{ settings: SettingRow[] }>("/api/admin/settings");
export const listSettingsOptions = () => api<SettingsOptions>("/api/admin/settings/options");
export const saveSetting = (key: string, value: string | null) =>
  api<SettingSaveResult>(`/api/admin/settings/${key}`, { method: "PUT", body: JSON.stringify({ value }) });
