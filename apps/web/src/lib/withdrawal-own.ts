import { ownWithdrawalMessage, type OwnWithdrawalAction } from "@albion-hub/shared";

/**
 * Motivo que a tela mostra antes do clique quando quem age é o dono do saque e não é admin (SS7, TASK-116).
 * A frase é a mesma que a API devolve no 403, então a tela só explica o que o servidor já recusaria — o
 * servidor continua sendo a trava. `null` = a ação está liberada para este usuário.
 */
export function ownWithdrawalBlock(ownerId: string, viewer: { id: string; roles: readonly string[] }, action: Extract<OwnWithdrawalAction, "approve" | "settle">): string | null {
  if (ownerId !== viewer.id || viewer.roles.includes("admin")) return null;
  return ownWithdrawalMessage(action);
}
