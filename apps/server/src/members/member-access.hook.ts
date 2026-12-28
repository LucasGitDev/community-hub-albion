/**
 * Gancho de acesso do membro (TASK-111): quem reage a banir ou desbanir fora do módulo de membros, como a call
 * fechada do evento, implementa isto. Sem bot a aplicação sobe sem o gancho e nada é chamado.
 */
export const MEMBER_ACCESS_HOOK = Symbol("MEMBER_ACCESS_HOOK");

export interface MemberAccessHook {
  /** Chamado depois do commit de banir ou desbanir. Quem chama não espera o resultado. */
  accessChanged(userId: string): void | Promise<void>;
}
