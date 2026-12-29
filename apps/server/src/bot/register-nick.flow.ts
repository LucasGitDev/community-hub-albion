import type { DbHandle, DiscordProfile } from "@albion-hub/db";
import { loadBotActor } from "../auth/bot-actor.js";
import { buildRegisterReply, type RegisterSurface } from "../domain/register-nick.js";
import { NickRegistrationService, toRegisterOutcome } from "../members/nick-registration.service.js";
import type { ReferrerInput } from "../members/referral.service.js";

/** Resultado do registro por um usuário do Discord: banido (nada tocado) ou a resposta pronta com o id da conta. */
export type DiscordRegisterOutcome = { banned: true } | { banned: false; reply: string; userId: string | null };

/**
 * Caminho do nick vindo do Discord, compartilhado por `/registrar` e pelo formulário das boas-vindas (TASK-120).
 * Banido é recusado antes de qualquer escrita (TASK-112). Quem não tem conta segue e a conta nasce no registro,
 * depois de a indicação ser conferida (TASK-123). A regra toda mora no NickRegistrationService.
 */
export async function registerNickFromDiscord(
  handle: DbHandle,
  registration: NickRegistrationService,
  profile: DiscordProfile,
  nick: string,
  referrer: ReferrerInput | null,
  surface: RegisterSurface,
): Promise<DiscordRegisterOutcome> {
  if ((await loadBotActor(handle.db, { discordId: profile.discordId })).status === "banned") return { banned: true };
  const { result, userId } = await registration.registerFromDiscord(profile, nick, referrer);
  return { banned: false, reply: buildRegisterReply(toRegisterOutcome(result), surface), userId };
}
