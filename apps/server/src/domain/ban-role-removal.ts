/**
 * Regra pura da remoção de cargos no banimento (TASK-113, BL1). Sem I/O: recebe o retrato do membro e do bot
 * no Discord e diz, cargo a cargo, o que tentar e, quando não der, por quê.
 *
 * O Discord não aceita o bot mexer em: cargo de integração (inclusive o de impulsionador), cargo igual ou
 * acima do mais alto do bot, e nada do dono do servidor. Sem a permissão Gerenciar Cargos, nenhum sai.
 * Esses casos são decididos **antes** de chamar o Discord, para a tela dizer o motivo certo em vez de um
 * erro 50013 genérico.
 */

/** Cargo como o Discord o mostra agora. `position` define a hierarquia. */
export interface GuildRoleSnapshot {
  id: string;
  name: string;
  position: number;
  /** Cargo criado por integração (bot, impulsionador do servidor): só sai pela própria integração. */
  managed: boolean;
}

/** Retrato da pessoa e do bot na guild, lido de uma vez para a decisão sair de um único momento. */
export interface MemberRolesSnapshot {
  /** Dono da guild: o Discord não deixa bot alterar nada dele. */
  isOwner: boolean;
  /** O bot tem Gerenciar Cargos na guild. */
  botCanManageRoles: boolean;
  /** Posição do cargo mais alto do bot. Cargo igual ou acima dele não sai. */
  botTopPosition: number;
  /** Cargos do membro, sem o @everyone. */
  roles: GuildRoleSnapshot[];
}

export interface PlannedRoleRemoval {
  roleId: string;
  roleName: string;
  /** `null` = o serviço tenta tirar. Texto = não tenta, e esse é o motivo guardado e mostrado. */
  skipReason: string | null;
}

export const SKIP_OWNER = "Dono do servidor: o Discord não deixa o bot tirar cargos dele.";
export const SKIP_INTEGRATION = "Cargo de integração (ex.: impulsionador do servidor): só sai pela própria integração.";
export const SKIP_NO_PERMISSION = "O bot não tem a permissão Gerenciar Cargos. Libere essa permissão para o cargo do bot.";
export const SKIP_HIERARCHY = "Cargo igual ou acima do mais alto do bot. Suba o cargo do bot na hierarquia do servidor.";

/** Limite de motivo de auditoria do Discord. Acima disso a chamada é recusada, então o texto é cortado. */
const AUDIT_REASON_MAX = 512;

/**
 * Lista os cargos na ordem de hierarquia (mais alto primeiro), com o motivo de cada um que não sai.
 * Ordem das recusas: dono, integração, permissão, hierarquia. A primeira que vale é a que aparece.
 */
export function planBanRoleRemoval(snapshot: MemberRolesSnapshot): PlannedRoleRemoval[] {
  return [...snapshot.roles]
    .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name, "pt-BR"))
    .map((role) => ({ roleId: role.id, roleName: role.name, skipReason: skipReasonFor(role, snapshot) }));
}

function skipReasonFor(role: GuildRoleSnapshot, snapshot: MemberRolesSnapshot): string | null {
  if (snapshot.isOwner) return SKIP_OWNER;
  if (role.managed) return SKIP_INTEGRATION;
  if (!snapshot.botCanManageRoles) return SKIP_NO_PERMISSION;
  if (role.position >= snapshot.botTopPosition) return SKIP_HIERARCHY;
  return null;
}

/** Motivo de auditoria do Discord: o prefixo em português e o motivo da staff, dentro do limite. */
export function banRoleAuditReason(reason: string): string {
  return `Banido no painel: ${reason}`.slice(0, AUDIT_REASON_MAX);
}
