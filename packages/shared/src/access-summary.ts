import { CAPABILITY_BY_NAME, CAPABILITY_SETS } from "./capabilities.js";
import type { Role } from "./roles.js";

/**
 * Resumo de acesso de uma pessoa (TASK-052.03, AC9): o texto que o painel mostra no lugar do papel quando o
 * conjunto foi ajustado. É a única regra de texto para a lista da tela Acessos, o menu, o perfil e a lista de
 * membros, então uma pessoa nunca aparece com dois nomes diferentes.
 *
 * Decide pelas capacidades gravadas. A marca `caller` ou `staff` só entra para escolher o nome do conjunto:
 * ela vale quando a pessoa tem o conjunto inteiro (o PUT mantém essa regra), e "ajustado" é o que sobra
 * quando há capacidade a mais ou a menos. Nome desconhecido não conta (PF6).
 */
export type AccessSummaryKind = "admin" | "staff" | "staff_adjusted" | "caller" | "caller_adjusted" | "count" | "basic";

export interface AccessSummary {
  kind: AccessSummaryKind;
  label: string;
  /** Quantas capacidades conhecidas a pessoa tem. Admin mostra zero: o acesso é total, não uma lista. */
  count: number;
}

export function accessSummary(input: { roles: readonly Role[]; capabilities: readonly string[] }): AccessSummary {
  if (input.roles.includes("admin")) return { kind: "admin", label: "Acesso total", count: 0 };

  const known = new Set(input.capabilities.filter((name) => CAPABILITY_BY_NAME.has(name)));
  const count = known.size;
  // Conjunto inteiro presente e nada além dele: o nome do conjunto; qualquer diferença vira "ajustado".
  const setOf = (role: "staff" | "caller") => {
    const set = CAPABILITY_SETS[role];
    const complete = set.every((name) => known.has(name));
    return complete && count === set.length;
  };

  if (input.roles.includes("staff") && CAPABILITY_SETS.staff.every((n) => known.has(n))) {
    return setOf("staff") ? { kind: "staff", label: "Staff", count } : { kind: "staff_adjusted", label: "Staff, ajustado", count };
  }
  if (input.roles.includes("caller") && CAPABILITY_SETS.caller.every((n) => known.has(n))) {
    return setOf("caller") ? { kind: "caller", label: "Caller", count } : { kind: "caller_adjusted", label: "Caller, ajustado", count };
  }
  if (count === 0) return { kind: "basic", label: "Sem permissões extras", count };
  return { kind: "count", label: count === 1 ? "1 permissão" : `${count} permissões`, count };
}
