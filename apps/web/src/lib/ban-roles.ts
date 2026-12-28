import type { BanRoleRemovalOutcome, BanRoleView } from "@albion-hub/shared";

/**
 * Regras de tela do banimento por cargos (TASK-113). Funções puras: o diálogo só desenha o que sai daqui,
 * e os testes unitários prendem estado e texto sem subir o painel.
 *
 * Nada aqui decide permissão nem o que foi gravado: a API já decidiu. Aqui só se lê o estado para escolher
 * o texto e os botões certos.
 */

/**
 * Motivo que a API grava enquanto o cargo ainda não foi tentado (`packages/db/src/ban-roles-repo.ts`).
 * Copiado porque o painel não importa o banco: se mudar lá, muda aqui.
 */
export const BAN_ROLE_PENDING_REASON = "Ainda não tentado";

/** Estado do relatório de cargos de um banido. `unverified` = nenhum cargo guardado (banido antes da TASK-113 ou bot desligado). */
export type BanRoleReportState = "unverified" | "in_progress" | "partial" | "complete";

export interface BanRoleSplit {
  removed: BanRoleView[];
  /** Não saiu, com o motivo que o Discord ou o bot deu. */
  kept: BanRoleView[];
  /** Ainda não tentado: a passada não chegou nele (ou ainda está rodando). */
  pending: BanRoleView[];
}

export function splitBanRoles(roles: readonly BanRoleView[]): BanRoleSplit {
  const removed = roles.filter((r) => r.status === "removed");
  const pending = roles.filter((r) => r.status === "not_removed" && r.reason === BAN_ROLE_PENDING_REASON);
  const kept = roles.filter((r) => r.status === "not_removed" && r.reason !== BAN_ROLE_PENDING_REASON);
  return { removed, kept, pending };
}

/** Pendente tem prioridade: enquanto houver cargo não tentado, a passada ainda não terminou (ou caiu no meio). */
export function banRoleReportState(roles: readonly BanRoleView[]): BanRoleReportState {
  if (roles.length === 0) return "unverified";
  const { kept, pending } = splitBanRoles(roles);
  if (pending.length > 0) return "in_progress";
  if (kept.length > 0) return "partial";
  return "complete";
}

export const pluralCargos = (n: number): string => (n === 1 ? "1 cargo" : `${n} cargos`);

/** Contagem curta para a linha de resumo: "12 tirados · 2 não saíram · 1 ainda não tentado". */
export function banRoleSummary(roles: readonly BanRoleView[]): string {
  const { removed, kept, pending } = splitBanRoles(roles);
  const parts = [`${removed.length} tirado${removed.length === 1 ? "" : "s"}`];
  if (kept.length > 0) parts.push(`${kept.length} não ${kept.length === 1 ? "saiu" : "saíram"}`);
  if (pending.length > 0) parts.push(`${pending.length} ainda não tentado${pending.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** Texto do motivo de quem não saiu. A API já grava em português; o fallback só cobre a falta dele. */
export const keptReasonText = (role: BanRoleView): string => role.reason ?? "motivo não informado";

/**
 * Texto do resultado. `ban`: logo depois de banir. `retry`: depois de tentar de novo, com o banimento já feito.
 * `outcome` é o desfecho da resposta (null quando a tela só tem a lista, sem resposta nova).
 */
export interface BanOutcomeCopy {
  tone: "success" | "warning" | "pending";
  title: string;
  body: string;
  /** Oferece "Tentar de novo" (cargo que não saiu ou remoção que não rodou). */
  retry: boolean;
  /** Oferece "Atualizar" (passada ainda rodando em segundo plano). */
  refresh: boolean;
}

export function banOutcomeCopy(input: {
  name: string;
  mode: "ban" | "retry";
  roles: readonly BanRoleView[];
  outcome: BanRoleRemovalOutcome | null;
  /** Frase pronta da API para o desfecho (`roleRemoval.message`). */
  message?: string;
}): BanOutcomeCopy | null {
  const { name, mode, roles, outcome, message } = input;
  const { removed } = splitBanRoles(roles);
  const state = banRoleReportState(roles);
  const keeps = mode === "ban" ? "O banimento já vale" : "O banimento continua valendo";

  if (state === "in_progress" || (state === "unverified" && outcome === "in_progress")) {
    const done = removed.length === 0 ? "" : removed.length === 1 ? "1 cargo já saiu. " : `${removed.length} cargos já saíram. `;
    return {
      tone: "pending",
      title: mode === "ban" ? `${name} foi banido: os cargos ainda estão sendo tirados` : `Os cargos de ${name} ainda estão sendo tirados`,
      body: `${done}O restante continua no Discord em segundo plano. Atualize para ver o que falta.`,
      retry: false,
      refresh: true,
    };
  }
  if (state === "complete") {
    return {
      tone: "success",
      title: mode === "ban" ? `${name} foi banido. Todos os cargos saíram` : `Todos os cargos de ${name} saíram`,
      body: `${pluralCargos(removed.length)} tirados no Discord.`,
      retry: false,
      refresh: false,
    };
  }
  if (state === "partial") {
    return {
      tone: "warning",
      title: mode === "ban" ? `${name} foi banido, mas alguns cargos não saíram` : `Alguns cargos de ${name} não saíram`,
      body: `${keeps}: o acesso está cortado. Veja abaixo o motivo de cada cargo e tente de novo.`,
      retry: true,
      refresh: false,
    };
  }
  // unverified: nenhum cargo guardado. Sem resposta nova não há o que anunciar (o banido antigo tem outro texto).
  if (outcome === null) return null;
  if (outcome === "completed") {
    return {
      tone: "success",
      title: mode === "ban" ? `${name} foi banido` : `Cargos de ${name}`,
      body: "O Discord não tinha cargo para tirar.",
      retry: false,
      refresh: false,
    };
  }
  return {
    tone: "warning",
    title: mode === "ban" ? `${name} foi banido, mas os cargos não foram tirados` : `Os cargos de ${name} não foram tirados`,
    body: `${message ?? "A remoção não rodou."} ${keeps} mesmo assim.`,
    retry: true,
    refresh: false,
  };
}

/** Banido sem cargo guardado: o texto diz que ainda não foi verificado. Nunca afirma que a pessoa não tinha cargo. */
export const UNVERIFIED_ROLES_TEXT = "Ainda não foi verificado quais cargos a pessoa tinha no Discord. Tire os cargos agora para conferir.";

export const UNBAN_ROLES_WARNING =
  "Os cargos tirados no banimento não voltam sozinhos. Depois de desbanir, devolva no Discord os que a pessoa deve ter. O cargo Membro volta na próxima aprovação de nick.";

/**
 * Texto depois de desbanir. A lista é só o que saiu, para devolver à mão. Sem cargo guardado, não há lista
 * vazia: o texto diz que não há o que devolver e que a conferência é no Discord.
 */
export function unbanRolesText(input: { removedRoles: readonly BanRoleView[]; hadStoredRoles: boolean }): string | null {
  if (input.removedRoles.length > 0) return `Devolva no Discord ${input.removedRoles.length === 1 ? "este cargo" : "estes cargos"}, se a pessoa deve ter.`;
  if (!input.hadStoredRoles) return "Não há cargos guardados neste banimento. Confira os cargos da pessoa direto no Discord.";
  return "Nenhum cargo foi tirado neste banimento.";
}
