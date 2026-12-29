import { CAPABILITIES, CAPABILITY_AREAS, CAPABILITY_BY_NAME, CAPABILITY_SETS, type CapabilityArea, type Role } from "@albion-hub/shared";

/**
 * Regras da tela Acessos (TASK-052.03), sem React. A API decide tudo de novo no PUT: aqui só se monta o rascunho
 * e se mostra o que cada clique muda, então nenhuma regra de acesso mora só na tela.
 */

/** Uma pessoa na lista da tela Acessos. Vem de `GET /api/admin/users`. */
export interface AccessPerson {
  id: string;
  discordUsername: string;
  displayName: string | null;
  gameNick: string | null;
  roles: Role[];
  capabilities: string[];
}

/** Como a pessoa aparece no painel: nick aprovado, e na falta dele o nome do Discord. */
export const personName = (p: Pick<AccessPerson, "gameNick" | "displayName" | "discordUsername">): string => p.gameNick || p.displayName || p.discordUsername;

/** Áreas na ordem do catálogo, com as capacidades de cada uma. */
export function capabilityGroups(): { area: CapabilityArea; title: string; items: (typeof CAPABILITIES)[number][] }[] {
  return (Object.keys(CAPABILITY_AREAS) as CapabilityArea[]).map((area) => ({
    area,
    title: CAPABILITY_AREAS[area],
    items: CAPABILITIES.filter((c) => c.area === area),
  }));
}

export const labelOf = (name: string): string => CAPABILITY_BY_NAME.get(name)?.label ?? name;
export const helpOf = (name: string): string => CAPABILITY_BY_NAME.get(name)?.help ?? "";

/** Exigências diretas de uma capacidade (o catálogo; não concedem nada sozinhas). */
export const requiresOf = (name: string): readonly string[] => CAPABILITY_BY_NAME.get(name)?.requires ?? [];

/** Tudo que a capacidade exige, direta e indiretamente, sem repetir. */
export function requiredClosure(name: string, seen: Set<string> = new Set()): string[] {
  for (const r of requiresOf(name)) {
    if (seen.has(r)) continue;
    seen.add(r);
    requiredClosure(r, seen);
  }
  return [...seen];
}

/** Capacidades que dependem de `name`, direta ou indiretamente: tirar `name` tira estas também. */
export function dependentsOf(name: string): string[] {
  const out = new Set<string>();
  const visit = (target: string) => {
    for (const c of CAPABILITIES) {
      if (!requiresOf(c.name).includes(target) || out.has(c.name)) continue;
      out.add(c.name);
      visit(c.name);
    }
  };
  visit(name);
  return [...out];
}

/**
 * Marca uma capacidade. Junto vem o que ela exige; `added` lista só o que entrou além dela, para a tela dizer.
 */
export function turnOn(selected: ReadonlySet<string>, name: string): { next: Set<string>; added: string[] } {
  const next = new Set(selected);
  next.add(name);
  const added: string[] = [];
  for (const r of requiredClosure(name)) {
    if (next.has(r) && selected.has(r)) continue;
    next.add(r);
    added.push(r);
  }
  return { next, added };
}

/**
 * Desmarca uma capacidade. Quem dependia dela sai junto; `removed` lista o que saiu além dela, para a tela dizer.
 */
export function turnOff(selected: ReadonlySet<string>, name: string): { next: Set<string>; removed: string[] } {
  const next = new Set(selected);
  next.delete(name);
  const removed: string[] = [];
  for (const d of dependentsOf(name)) {
    if (!next.has(d)) continue;
    next.delete(d);
    removed.push(d);
  }
  return { next, removed };
}

/** Soma um conjunto pronto ao rascunho (AC2): marca as caixas, não desmarca nada, e não salva. */
export function applySet(selected: ReadonlySet<string>, names: readonly string[]): Set<string> {
  return new Set([...selected, ...names]);
}

/** Limpar: rascunho sem nenhuma caixa. */
export const clearAll = (): Set<string> => new Set();

/** Conjunto pronto por nome de papel (`caller` ou `staff`), do catálogo. */
export const setOf = (role: "caller" | "staff"): readonly string[] => CAPABILITY_SETS[role];

/** O que o salvar vai fazer: entra e sai em relação ao que o servidor tem. Ordem do catálogo. */
export function diffSets(saved: readonly string[], draft: ReadonlySet<string>): { enter: string[]; leave: string[] } {
  const savedSet = new Set(saved);
  const order = CAPABILITIES.map((c) => c.name);
  const enter = order.filter((n) => draft.has(n) && !savedSet.has(n));
  const leave = order.filter((n) => savedSet.has(n) && !draft.has(n));
  return { enter, leave };
}

/** Capacidades que deixam o paid-in-game sem valer: marcar "pago no jogo" sem quem divide não serve (nota da task). */
export const DIVIDER_CAPABILITIES = ["events:run", "events:manage", "splits:manage"] as const;
export const needsDivider = (selected: ReadonlySet<string>): boolean =>
  selected.has("splits:paid-in-game") && !DIVIDER_CAPABILITIES.some((d) => selected.has(d));

/** Busca sem acento e sem caixa: "joao" acha "João". Vazio devolve todos. */
export const normalizeQuery = (raw: string): string =>
  raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

export function searchPeople<T extends Pick<AccessPerson, "gameNick" | "displayName" | "discordUsername">>(people: readonly T[], query: string): T[] {
  const q = normalizeQuery(query);
  if (!q) return [...people];
  return people.filter((p) => [p.gameNick, p.displayName, p.discordUsername].some((v) => v && normalizeQuery(v).includes(q)));
}

/** Frase de uma lista de nomes do catálogo: "Ver membros", "Ver membros e Banir membros". */
export const listLabels = (names: readonly string[]): string => {
  const labels = names.map(labelOf);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} e ${labels[labels.length - 1]}`;
};
