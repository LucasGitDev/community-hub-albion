import type { NickSyncReason } from "@albion-hub/shared";
import { isDiscordCallTimeout } from "./discord-errors.js";

/**
 * Motivo estável de uma ação de nick que o Discord recusou (TASK-106). Regra pura: o erro entra, o código sai.
 * Ordem: prazo do próprio serviço primeiro (não é culpa do Discord ter demorado para responder a um bot), depois
 * os códigos que a staff consegue resolver, e por fim o resto.
 */
export function nickSyncReasonOf(error: unknown): NickSyncReason {
  if (isDiscordCallTimeout(error)) return "timeout";
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  // 50001 (sem acesso) e 50013 (sem permissão) são o mesmo problema para a staff: o bot não consegue agir.
  if (code === 50001 || code === 50013) return "bot_permission";
  if (code === "GUILD_OWNER_NICKNAME") return "guild_owner";
  if (code === 10007) return "not_in_guild";
  return "other";
}
