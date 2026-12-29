import { IntentsBitField, REST, Routes } from "discord.js";
import { serverMembersIntentEnabled, welcomeOffWarning } from "../domain/bot-intents.js";

/** Prazo da leitura das flags no boot (TASK-120, NJ5): passou disso, sobe sem o intent. */
export const APPLICATION_READ_TIMEOUT_MS = 5_000;

/** Lê as flags da aplicação (GET /applications/@me). Sem retry: o prazo do boot não comporta nova tentativa. */
export type ApplicationFlagsReader = (token: string) => Promise<number>;

export const readApplicationFlags: ApplicationFlagsReader = async (token) => {
  const rest = new REST({ timeout: APPLICATION_READ_TIMEOUT_MS, retries: 0 }).setToken(token);
  const body = (await rest.get(Routes.currentApplication())) as { flags?: unknown } | null;
  if (typeof body?.flags !== "number") throw new Error("resposta sem flags");
  return body.flags;
};

/**
 * Intents do gateway no boot. Os de sempre mais GuildMembers só quando a permissão está ligada no portal. Falha
 * ou prazo estourado também sobe sem ele (o bot continua como antes) e vira uma linha de aviso. Nunca lança e
 * nunca registra o erro original, que pode carregar o token.
 */
export async function resolveGatewayIntents(input: {
  token: string;
  readFlags: ApplicationFlagsReader;
  logger: { warn(message: string): void };
}): Promise<number[]> {
  const base = [IntentsBitField.Flags.Guilds, IntentsBitField.Flags.GuildVoiceStates];
  let flags: number;
  try {
    flags = await withDeadline(input.readFlags(input.token), APPLICATION_READ_TIMEOUT_MS);
  } catch {
    input.logger.warn(welcomeOffWarning("read_failed"));
    return base;
  }
  if (!serverMembersIntentEnabled(flags)) {
    input.logger.warn(welcomeOffWarning("intent_off"));
    return base;
  }
  return [...base, IntentsBitField.Flags.GuildMembers];
}

/** Rejeita se a promessa não responder dentro do prazo. O timer é limpo quando a promessa termina primeiro. */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("prazo estourado")), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
