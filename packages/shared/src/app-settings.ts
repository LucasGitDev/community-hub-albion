import { ALBION_REGIONS } from "./albion.js";

/**
 * Catálogo das configurações de funcionamento (TASK-122). Saíram da env: o admin escolhe no painel e
 * só root edita (é o papel admin). A chave é o nome da env antiga, para a semente do primeiro boot.
 */
export const APP_SETTING_TYPES = ["text_channel", "voice_channel", "category", "role", "emoji", "region"] as const;
export type AppSettingType = (typeof APP_SETTING_TYPES)[number];

export type AppSettingKey =
  | "DISCORD_STAFF_CHANNEL_ID"
  | "DISCORD_EVENTS_CHANNEL_ID"
  | "DISCORD_TIMELINE_CHANNEL_ID"
  | "DISCORD_BLACKLIST_CHANNEL_ID"
  | "DISCORD_WAITING_VOICE_CHANNEL_ID"
  | "DISCORD_EVENT_CATEGORY_ID"
  | "DISCORD_MEMBER_ROLE_ID"
  | "DISCORD_BUFFUNFA_EMOJI_ID"
  | "ALBION_REGION";

export interface AppSettingDefinition {
  key: AppSettingKey;
  label: string;
  /** Frase do que a configuração liga, mostrada na linha da tela. */
  help: string;
  type: AppSettingType;
  section: "channels" | "voice" | "members" | "albion";
  /** Sem ela a função fica desligada; com o bot ligado e sem ela, a função pede configuração (não derruba o bot). */
  required: boolean;
}

const DEFINITIONS = [
  { key: "DISCORD_STAFF_CHANNEL_ID", label: "Canal da staff", help: "Pedidos de apelido, saques parados e avisos da blacklist.", type: "text_channel", section: "channels", required: true },
  { key: "DISCORD_EVENTS_CHANNEL_ID", label: "Canal de eventos", help: "Embed de inscrição de cada evento aberto.", type: "text_channel", section: "channels", required: true },
  { key: "DISCORD_TIMELINE_CHANNEL_ID", label: "Canal da timeline", help: "Registro das operações para admins. Mostra valores; não use canal visível para todos.", type: "text_channel", section: "channels", required: false },
  { key: "DISCORD_BLACKLIST_CHANNEL_ID", label: "Mural da blacklist", help: "Mural com quem está na blacklist. Mostra nomes; não use canal visível para todos.", type: "text_channel", section: "channels", required: false },
  { key: "DISCORD_WAITING_VOICE_CHANNEL_ID", label: "Canal de espera", help: "Canal de voz \"Aguardando Evento\": o início de evento só arrasta quem está aqui.", type: "voice_channel", section: "voice", required: true },
  { key: "DISCORD_EVENT_CATEGORY_ID", label: "Categoria dos eventos", help: "Onde o canal de voz de cada evento é criado e apagado.", type: "category", section: "voice", required: true },
  { key: "DISCORD_MEMBER_ROLE_ID", label: "Cargo Membro", help: "Cargo dado na primeira aprovação de apelido.", type: "role", section: "members", required: true },
  { key: "DISCORD_BUFFUNFA_EMOJI_ID", label: "Emoji da Buffunfa", help: "Emoji usado na Buffunfa. Vazio: o bot procura pelo nome ou cria a partir do PNG.", type: "emoji", section: "members", required: false },
  { key: "ALBION_REGION", label: "Região do Albion", help: "Confere o apelido na API pública do Albion. Vazio: a conferência fica desligada.", type: "region", section: "albion", required: false },
] as const satisfies readonly AppSettingDefinition[];

export const APP_SETTINGS: readonly AppSettingDefinition[] = DEFINITIONS;

export const APP_SETTING_KEYS: readonly AppSettingKey[] = DEFINITIONS.map((s) => s.key as AppSettingKey);

export function appSettingDefinition(key: string): AppSettingDefinition | undefined {
  return APP_SETTINGS.find((s) => s.key === key);
}

export function isAppSettingKey(key: string): key is AppSettingKey {
  return appSettingDefinition(key) !== undefined;
}

/** Ids de snowflake do Discord: 17 a 20 dígitos. Sempre texto; nunca número (perderia precisão). */
export const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

/** Valor aceito pelo servidor antes de qualquer consulta ao Discord. Região é um dos códigos do Albion. */
export function isValidAppSettingFormat(type: AppSettingType, value: string): boolean {
  if (type === "region") return (ALBION_REGIONS as readonly string[]).includes(value);
  return SNOWFLAKE_PATTERN.test(value);
}
