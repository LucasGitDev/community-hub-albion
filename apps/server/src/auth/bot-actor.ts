import { defineAbilityFor, type AppAbility } from "@albion-hub/shared";
import { findUserIdByDiscordId, getBanStatus, loadAccess, type Database } from "@albion-hub/db";

/**
 * Texto efêmero para quem está banido e clicou ou digitou algo no bot (TASK-112). Sem o motivo: ele pode
 * ser sensível, e quem precisa dele pergunta à staff. O botão de inscrição mantém o texto próprio, que já
 * mostra o motivo.
 */
export const BOT_BANNED_REPLY = "Sua conta está banida no painel e não pode fazer isso.";

/** Quem age pelo bot, já conferido contra o banimento **agora**: sem cache, a cada interação. */
export type BotActor =
  | { status: "unregistered" }
  | { status: "banned"; banReason: string }
  | { status: "ok"; userId: string; ability: AppAbility };

/** Quem é o ator: o snowflake do Discord (interação) ou o id interno (chamada do serviço). */
export type BotActorRef = { discordId: string } | { userId: string };

/**
 * Única porta do bot para montar a permissão de quem age (TASK-112). Ordem: achar o usuário, conferir o
 * banimento, só então ler os papéis e montar a CASL. Quem não tem conta vira `unregistered`, e cada
 * comando decide o que isso significa (o /registrar e o /indicacao criam a conta). Erro do banco sobe
 * para quem chamou, que deve recusar: nunca liberar quando não conseguiu conferir.
 */
export async function loadBotActor(db: Database, ref: BotActorRef): Promise<BotActor> {
  const userId = "discordId" in ref ? await findUserIdByDiscordId(db, ref.discordId) : ref.userId;
  if (!userId) return { status: "unregistered" };
  const ban = await getBanStatus(db, userId);
  if (ban) return { status: "banned", banReason: ban.banReason };
  const access = await loadAccess(db, userId);
  return { status: "ok", userId, ability: defineAbilityFor({ id: userId, ...access }) };
}
