/**
 * Server Members Intent (TASK-120, NJ5). É um intent privilegiado: pedi-lo sem estar ligado no portal do Discord
 * faz o login falhar ("Used disallowed intents"). Por isso o bot só pede o intent quando a aplicação o tem ligado.
 * Bits de `flags` da aplicação (GET /applications/@me): GatewayGuildMembers = 1<<14, GatewayGuildMembersLimited = 1<<15.
 */
export const GATEWAY_GUILD_MEMBERS_FLAG = 1 << 14;
export const GATEWAY_GUILD_MEMBERS_LIMITED_FLAG = 1 << 15;

/** Liga o intent se qualquer um dos dois bits estiver ativo (o "limited" vale para bots com menos de 100 servidores). */
export function serverMembersIntentEnabled(applicationFlags: number): boolean {
  return (applicationFlags & (GATEWAY_GUILD_MEMBERS_FLAG | GATEWAY_GUILD_MEMBERS_LIMITED_FLAG)) !== 0;
}

/**
 * Aviso de uma linha no log quando as boas-vindas ficam desligadas. `intent_off`: a permissão não está ligada.
 * `read_failed`: a consulta ao Discord falhou, então o bot sobe sem o intent por precaução. Nunca leva o token.
 */
export function welcomeOffWarning(reason: "intent_off" | "read_failed"): string {
  const cause = reason === "intent_off" ? "a permissão Server Members Intent não está ligada" : "não consegui ler as permissões do bot no Discord";
  return `Boas-vindas no privado desligadas: ${cause}. Para ligar: Discord Developer Portal → sua aplicação → Bot → Server Members Intent, e reinicie o servidor.`;
}
