import { BAN_ROLE_PENDING_REASON, type BanRoleRemovalOutcome, type BanRoleView } from "@albion-hub/shared";

/**
 * Regras de tela do banimento por cargos (TASK-113). Funções puras: o diálogo só desenha o que sai daqui,
 * e os testes unitários prendem estado e texto sem subir o painel.
 *
 * Nada aqui decide permissão nem o que foi gravado: a API já decidiu. Aqui só se lê o estado para escolher
 * o texto e os botões certos.
 */

/** Estado do relatório de cargos de um banido. `unverified` = nenhum cargo guardado (banido antes da TASK-113 ou bot desligado). */
export type BanRoleReportState = "unverified" | "in_progress" | "partial" | "complete";

export interface BanRoleSplit {
  removed: BanRoleView[];
  /** Não saiu, com o motivo que o Discord ou o bot deu. */
  kept: BanRoleView[];
  /** Ainda não tentado: a passada não chegou nele (ou caiu no meio). */
  pending: BanRoleView[];
}

export function splitBanRoles(roles: readonly BanRoleView[]): BanRoleSplit {
  const removed = roles.filter((r) => r.status === "removed");
  const pending = roles.filter((r) => r.status === "not_removed" && r.reason === BAN_ROLE_PENDING_REASON);
  const kept = roles.filter((r) => r.status === "not_removed" && r.reason !== BAN_ROLE_PENDING_REASON);
  return { removed, kept, pending };
}

/** Pendente tem prioridade: enquanto houver cargo não tentado, a passada não terminou (ou caiu no meio). */
export function banRoleReportState(roles: readonly BanRoleView[]): BanRoleReportState {
  if (roles.length === 0) return "unverified";
  const { kept, pending } = splitBanRoles(roles);
  if (pending.length > 0) return "in_progress";
  if (kept.length > 0) return "partial";
  return "complete";
}

/** "1 cargo" / "N cargos": o plural certo em todo texto da tela. */
export const pluralCargos = (n: number): string => (n === 1 ? "1 cargo" : `${n} cargos`);

/** Resumo do relatório: "1 cargo tirado · 2 cargos não saíram · 1 cargo ainda não tentado". Só entra o que tem número. */
export function banRoleSummary(roles: readonly BanRoleView[]): string {
  const { removed, kept, pending } = splitBanRoles(roles);
  const parts: string[] = [];
  if (removed.length > 0) parts.push(`${pluralCargos(removed.length)} tirado${removed.length === 1 ? "" : "s"}`);
  if (kept.length > 0) parts.push(kept.length === 1 ? "1 cargo não saiu" : `${kept.length} cargos não saíram`);
  if (pending.length > 0) parts.push(pending.length === 1 ? "1 cargo ainda não tentado" : `${pending.length} cargos ainda não tentados`);
  return parts.length > 0 ? parts.join(" · ") : "Nenhum cargo";
}

export type BanOutcomeTone = "success" | "warning" | "pending" | "neutral";

/** De onde veio o estado: resposta de banir, de tentar de novo, ou a lista aberta sem resposta nova. */
export type BanOutcomeSource = "ban" | "retry" | "list";

export interface BanOutcomeCopy {
  tone: BanOutcomeTone;
  title: string;
  body: string;
  /** Oferece "Tentar de novo" (outline). */
  retry: boolean;
  /** Oferece "Atualizar" (outline). */
  refresh: boolean;
}

export interface BanOutcomeInput {
  name: string;
  source: BanOutcomeSource;
  roles: readonly BanRoleView[];
  /** Desfecho da resposta; `null` quando não há resposta nova. */
  outcome: BanRoleRemovalOutcome | null;
  /** Frase pronta da API para o desfecho (`roleRemoval.message`). */
  message?: string;
  /** Último "Atualizar" não mudou nada: a passada pode ter caído, e o texto não pode dizer que continua. */
  stale?: boolean;
}

/**
 * Texto do resultado, ou `null` quando não há o que anunciar (lista de quem está bem resolvido, ou banido antigo
 * sem resposta nova, cujo texto próprio é `UNVERIFIED_ROLES_TEXT`).
 */
export function banOutcomeCopy(input: BanOutcomeInput): BanOutcomeCopy | null {
  const { name, source, roles, outcome, message, stale = false } = input;
  const { removed } = splitBanRoles(roles);
  const state = banRoleReportState(roles);
  const isBan = source === "ban";
  const keeps = isBan ? "O banimento já vale" : "O banimento continua valendo";

  if (state === "in_progress" || (state === "unverified" && outcome === "in_progress")) {
    // Lista aberta, ou "Atualizar" que não mudou nada: não há como saber se a passada ainda roda. O texto diz isso.
    if (source === "list" || stale) {
      return {
        tone: "warning",
        title: stale ? `O resultado dos cargos de ${name} não mudou` : `${name}: há cargos sem resultado`,
        body: "A remoção pode ter sido interrompida, por exemplo se o servidor reiniciou. Atualize para ver o estado, ou tente de novo para tirar os que faltam.",
        retry: true,
        refresh: true,
      };
    }
    const done = removed.length === 0 ? "" : removed.length === 1 ? "1 cargo já saiu. " : `${removed.length} cargos já saíram. `;
    return {
      tone: "pending",
      title: isBan ? `${name} foi banido: os cargos ainda estão sendo tirados` : `Os cargos de ${name} ainda estão sendo tirados`,
      body: `${done}O restante continua no Discord em segundo plano. Atualize para ver o que falta.`,
      retry: false,
      refresh: true,
    };
  }
  if (source === "list") return null;

  if (state === "complete") {
    return {
      tone: "success",
      title: isBan ? `${name} foi banido. Todos os cargos saíram` : `Todos os cargos de ${name} saíram`,
      body: `${pluralCargos(removed.length)} tirado${removed.length === 1 ? "" : "s"} no Discord.`,
      retry: false,
      refresh: false,
    };
  }
  if (state === "partial") {
    return {
      tone: "warning",
      title: isBan ? `${name} foi banido, mas alguns cargos não saíram` : `Alguns cargos de ${name} não saíram`,
      body: `${keeps}: o acesso está cortado. Veja abaixo o motivo de cada cargo e tente de novo.`,
      retry: true,
      refresh: false,
    };
  }

  // unverified: nenhum cargo guardado. Sem resposta nova não há o que anunciar.
  if (outcome === null) return null;
  if (outcome === "completed") {
    return { tone: "success", title: isBan ? `${name} foi banido` : `Cargos de ${name}`, body: "O Discord não tinha cargo para tirar.", retry: false, refresh: false };
  }
  if (outcome === "not_in_guild") {
    return {
      tone: "neutral",
      title: isBan ? `${name} foi banido. Fora do servidor, sem cargos para tirar` : `${name} está fora do servidor, sem cargos para tirar`,
      body: `${keeps}. Se a pessoa voltar ao servidor, tente de novo para tirar os cargos.`,
      retry: true,
      refresh: false,
    };
  }
  return {
    tone: "warning",
    title: isBan ? `${name} foi banido, mas os cargos não foram tirados` : `Os cargos de ${name} não foram tirados`,
    body: `${message ?? "A remoção não rodou."} ${keeps} mesmo assim.`,
    retry: true,
    refresh: false,
  };
}

/** Banido sem cargo guardado e sem resposta nova: não afirma que não tinha cargo, porque isso não se sabe sem olhar o Discord. */
export const UNVERIFIED_ROLES_TEXT = "Ainda não foi verificado quais cargos a pessoa tinha no Discord. Tire os cargos agora e confira o resultado.";

/** Aviso antes de desbanir. Só aparece se algum cargo saiu no banimento: sem cargo tirado, não há o que devolver. */
export const UNBAN_ROLES_WARNING = "Ao desbanir, os cargos tirados não voltam sozinhos. O cargo Membro volta na próxima aprovação de nick.";

/**
 * Texto depois de desbanir. A lista é só o que saiu, para devolver à mão. Sem cargo guardado, não há lista
 * vazia: o texto diz que não há o que devolver e que a conferência é no Discord.
 */
export function unbanRolesText(input: { removedRoles: readonly BanRoleView[]; hadStoredRoles: boolean }): string {
  if (input.removedRoles.length > 0) return `Devolva no Discord ${input.removedRoles.length === 1 ? "este cargo" : "estes cargos"}, se a pessoa deve ter.`;
  if (!input.hadStoredRoles) return "Não há cargos guardados neste banimento. Confira os cargos da pessoa direto no Discord.";
  return "Nenhum cargo foi tirado neste banimento.";
}

/**
 * Lista depois de uma nova tentativa. A resposta traz os cargos do banco; resposta vazia (bot desligado, ou a
 * passada não listou nada) não apaga a lista que já estava na tela.
 */
export function rolesAfterRetry(response: readonly BanRoleView[], current: readonly BanRoleView[]): BanRoleView[] {
  return response.length > 0 ? [...response] : [...current];
}
