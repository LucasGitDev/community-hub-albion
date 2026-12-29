import { describe, expect, it } from "vitest";
import { CAPABILITIES, CAPABILITY_AREAS, CAPABILITY_SETS, capabilityRequirementErrors, type CapabilityName } from "./capabilities.js";
import { asSubject, canMarkPaidInGame, canOpenEventCentral, canReadAnyWithdrawal, canSeeWithdrawalQueue, defineAbilityFor, type Action, type AppAbility, type SubjectType } from "./permissions.js";
import { SHOP_CAPABILITIES } from "./shop.js";

const ME = "u-me";
const OTHER = "u-other";

type Check = [Action, SubjectType, ("own" | "other")?];

const holding = (...capabilities: string[]) => defineAbilityFor({ id: ME, roles: ["member"], capabilities });
const member = holding();

function can(ability: AppAbility, [action, subject, who]: Check): boolean {
  if (!who || subject === "all") return ability.can(action, subject);
  const id = who === "own" ? ME : OTHER;
  return ability.can(action, asSubject(subject, { userId: id, ownerId: id } as never) as Parameters<AppAbility["can"]>[1]);
}

/** Cada capacidade sozinha: o que ela promete e uma amostra do que continua fora. */
const EXPECTED: Record<CapabilityName, { can: Check[]; cannot: Check[] }> = {
  "events:run": {
    can: [
      ["create", "Event"],
      ...(["update", "start", "finish", "cancel", "archive", "distribute"] as const).map((a): Check => [a, "Event", "own"]),
      ["read", "EventTemplate"],
      ["read", "LootSplit"],
    ],
    cannot: [
      // AC#4: nada no evento de outra pessoa.
      ...(["update", "start", "finish", "cancel", "archive", "distribute", "manage"] as const).map((a): Check => [a, "Event", "other"]),
      ["update", "EventTemplate"],
      ["manage", "LootSplit"],
      ["create", "InGamePayment"],
    ],
  },
  "events:manage": {
    can: [["create", "Event"], ["manage", "Event", "other"], ["distribute", "Event", "other"], ["read", "EventTemplate"], ["read", "LootSplit"]],
    cannot: [["update", "EventTemplate"], ["manage", "LootSplit"], ["create", "InGamePayment"], ["read", "Wallet", "other"]],
  },
  "templates:manage": {
    can: [["read", "EventTemplate"], ["create", "EventTemplate"], ["update", "EventTemplate"], ["delete", "EventTemplate"]],
    cannot: [["create", "Event"], ["update", "Event", "other"], ["read", "LootSplit"]],
  },
  "splits:manage": {
    can: [["read", "LootSplit"], ["manage", "LootSplit"], ["distribute", "Event", "other"], ["read", "Event", "other"]],
    cannot: [["update", "Event", "other"], ["create", "Event"], ["create", "InGamePayment"], ["read", "Wallet", "other"]],
  },
  "splits:paid-in-game": {
    can: [["create", "InGamePayment"]],
    cannot: [["distribute", "Event", "own"], ["distribute", "Event", "other"], ["read", "LootSplit"], ["settle", "Withdrawal", "other"]],
  },
  "wallets:view": {
    can: [["read", "Wallet", "other"], ["read", "Withdrawal", "other"]],
    cannot: [["approve", "Withdrawal"], ["createFor", "Withdrawal"], ["read", "MemberProfile"]],
  },
  "withdrawals:approve": {
    can: [["read", "Withdrawal", "other"], ["approve", "Withdrawal"]],
    cannot: [["reject", "Withdrawal"], ["settle", "Withdrawal"], ["createFor", "Withdrawal"], ["read", "Wallet", "other"]],
  },
  "withdrawals:reject": {
    can: [["read", "Withdrawal", "other"], ["reject", "Withdrawal"]],
    cannot: [["approve", "Withdrawal"], ["settle", "Withdrawal"], ["createFor", "Withdrawal"]],
  },
  "withdrawals:pay": {
    can: [["read", "Withdrawal", "other"], ["settle", "Withdrawal"]],
    cannot: [["approve", "Withdrawal"], ["reject", "Withdrawal"], ["createFor", "Withdrawal"], ["create", "InGamePayment"]],
  },
  "withdrawals:open": {
    can: [["read", "Wallet", "other"], ["createFor", "Withdrawal"]],
    cannot: [["read", "Withdrawal", "other"], ["approve", "Withdrawal"], ["reject", "Withdrawal"], ["settle", "Withdrawal"]],
  },
  "requests:review": {
    can: [["read", "MemberRequest", "other"], ["approve", "MemberRequest"], ["reject", "MemberRequest"]],
    cannot: [["read", "MemberProfile"], ["ban", "Ban"]],
  },
  "members:view": {
    can: [["read", "MemberProfile"]],
    cannot: [["update", "MemberProfile"], ["ban", "Ban"], ["read", "Wallet", "other"], ["read", "Referral"]],
  },
  "members:edit": {
    can: [["read", "MemberProfile"], ["update", "MemberProfile"]],
    cannot: [["ban", "Ban"], ["approve", "MemberRequest"]],
  },
  "bans:manage": {
    can: [["ban", "Ban"]],
    cannot: [["read", "MemberProfile"], ["update", "MemberProfile"]],
  },
  "blacklist:manage": {
    can: [["create", "Blacklist"], ["read", "Blacklist"], ["update", "Blacklist"], ["delete", "Blacklist"]],
    cannot: [["ban", "Ban"], ["read", "MemberProfile"], ["read", "Wallet", "other"]],
  },
  "shop:manage": {
    can: [["manage", "ShopItem"]],
    cannot: [["fulfill", "ShopOrder"], ["read", "ShopOrder", "other"]],
  },
  "shop:fulfill": {
    can: [["read", "ShopOrder", "other"], ["fulfill", "ShopOrder"], ["cancel", "ShopOrder", "other"]],
    cannot: [["manage", "ShopItem"]],
  },
  "referrals:view": {
    can: [["read", "Referral"]],
    cannot: [["reverse", "Referral"], ["read", "MemberProfile"]],
  },
  "referrals:reverse": {
    can: [["read", "Referral"], ["reverse", "Referral"]],
    cannot: [["read", "Wallet", "other"]],
  },
};

describe("catálogo de capacidades (TASK-052.01)", () => {
  it("nomes únicos em dominio:acao, com área, rótulo e frase (AC#1)", () => {
    const names = CAPABILITIES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of CAPABILITIES) {
      expect(c.name).toMatch(/^[a-z]+:[a-z-]+$/);
      expect(Object.keys(CAPABILITY_AREAS)).toContain(c.area);
      expect(c.label.trim()).not.toBe("");
      expect(c.help).toMatch(/\.$/);
    }
    // Agrupada: cada área aparece num bloco só.
    const areas = CAPABILITIES.map((c) => c.area).filter((area, i, all) => area !== all[i - 1]);
    expect(areas).toEqual(Object.keys(CAPABILITY_AREAS));
    expect(names).toEqual(expect.arrayContaining(Object.keys(SHOP_CAPABILITIES)));
  });

  it("todo o catálogo está em pelo menos um conjunto pronto", () => {
    const inSets = new Set<string>([...CAPABILITY_SETS.caller, ...CAPABILITY_SETS.staff]);
    expect(CAPABILITIES.filter((c) => !inSets.has(c.name))).toEqual([]);
  });

  it.each(CAPABILITIES.map((c) => c.name))("%s sozinha concede o que promete e nada da amostra proibida", (name) => {
    const ability = holding(name);
    for (const check of EXPECTED[name].can) expect([check.join(" "), can(ability, check)]).toEqual([check.join(" "), true]);
    for (const check of EXPECTED[name].cannot) expect([check.join(" "), can(ability, check)]).toEqual([check.join(" "), false]);
  });

  it("nome desconhecido não concede nada e não derruba os outros (AC#3, PF6)", () => {
    const junk = ["nada:existe", "", "events", "toString", "__proto__", "constructor", "manage:all"];
    expect(holding(...junk).rules).toEqual(member.rules);
    expect(holding(...junk, "bans:manage").rules).toEqual(holding("bans:manage").rules);
  });

  it("nenhuma capacidade, nem todas juntas, concede permissão ou papel (AC#7, PF5)", () => {
    const everything = holding(...CAPABILITIES.map((c) => c.name));
    for (const action of ["manage", "read", "create", "update", "delete", "approve"] as const) {
      expect(everything.can(action, "UserRole")).toBe(false);
      expect(everything.can(action, "all")).toBe(false);
    }
  });

  it("capacidade da pessoa soma com o conjunto do papel, sem repetir regra", () => {
    const caller = defineAbilityFor({ id: ME, roles: ["member", "caller"], capabilities: CAPABILITY_SETS.caller });
    const extra = defineAbilityFor({ id: ME, roles: ["member", "caller"], capabilities: [...CAPABILITY_SETS.caller, "events:run", "bans:manage"] });
    expect(extra.rules).toHaveLength(caller.rules.length + 1);
    expect(extra.can("ban", "Ban")).toBe(true);
  });

  it("aprovar, recusar, pagar ou só ver: qualquer uma enxerga a fila; o básico do membro não (AC#5)", () => {
    for (const name of ["wallets:view", "withdrawals:approve", "withdrawals:reject", "withdrawals:pay"])
      expect(canReadAnyWithdrawal(holding(name))).toBe(true);
    // Abrir saque para outro não mostra a fila: a frase da permissão só promete o saldo.
    expect(canReadAnyWithdrawal(holding("withdrawals:open"))).toBe(false);
    expect(canReadAnyWithdrawal(member)).toBe(false);
    expect(canReadAnyWithdrawal(holding("events:run"))).toBe(false);
  });

  it("pago no jogo exige a capacidade e o split daquele evento (AC#6, PF10)", () => {
    const paid = "splits:paid-in-game";
    expect(canMarkPaidInGame(holding(paid), ME)).toBe(false);
    expect(canMarkPaidInGame(holding("events:run"), ME)).toBe(false);
    expect(canMarkPaidInGame(holding("events:manage", "splits:manage"), OTHER)).toBe(false);
    expect(canMarkPaidInGame(holding("events:run", paid), ME)).toBe(true);
    expect(canMarkPaidInGame(holding("events:run", paid), OTHER)).toBe(false);
    expect(canMarkPaidInGame(holding("events:manage", paid), OTHER)).toBe(true);
    expect(canMarkPaidInGame(holding("splits:manage", paid), OTHER)).toBe(true);
    for (const set of [CAPABILITY_SETS.caller, CAPABILITY_SETS.staff]) expect(set).toContain(paid);
  });
});

/**
 * Permissão por pessoa (TASK-052.02): capacidade gravada só vale com papel, nome desconhecido não concede nada,
 * e as três capacidades que definem e pagam o prêmio em Buffunfa dizem isso na frase (AC12).
 */
describe("capacidades gravadas por pessoa (TASK-052.02)", () => {
  it("sem nenhum papel, capacidade gravada não vale nada (nem admin de fato)", () => {
    const semPapel = defineAbilityFor({ id: ME, roles: [], capabilities: [...CAPABILITIES.map((c) => c.name)] });
    expect(semPapel.rules).toEqual([]);
    expect(semPapel.can("read", "Event")).toBe(false);
  });

  it("nome desconhecido é ignorado, e nada além do próprio nome muda a permissão", () => {
    const comLixo = defineAbilityFor({ id: ME, roles: ["member"], capabilities: ["inventado:tudo", "toString", "__proto__"] });
    expect(comLixo.rules.map((r) => JSON.stringify(r)).sort()).toEqual(member.rules.map((r) => JSON.stringify(r)).sort());
    expect(comLixo.can("manage", "all")).toBe(false);
  });

  it("o extrato da guilda é de wallets:view; withdrawals:open sozinho não abre o extrato (item 10)", () => {
    expect(holding("wallets:view").can("read", "GuildLedger")).toBe(true);
    expect(holding("withdrawals:open").can("read", "GuildLedger")).toBe(false);
    expect(holding("withdrawals:open").can("read", "Wallet")).toBe(true);
  });

  it("quem define e paga o prêmio em Buffunfa tem a frase dizendo isso (AC12)", () => {
    for (const name of ["events:run", "events:manage", "splits:manage"]) {
      expect(CAPABILITIES.find((c) => c.name === name)?.help, name).toMatch(/Buffunfa/);
    }
    expect(holding("events:run").can("distribute", asSubject("Event", { ownerId: ME }))).toBe(true);
  });

  it("withdrawals:open é o que a frase diz: saque já pago no jogo também pede pagar (AC11)", () => {
    expect(CAPABILITIES.find((c) => c.name === "withdrawals:open")?.help).toMatch(/Pagar saques/);
  });
});

describe("capacidades que dependem de outra (requires, TASK-052.02 item 4)", () => {
  const requiring = CAPABILITIES.filter((c) => c.requires && c.requires.length > 0);

  it("os requisitos existem no catálogo e nenhuma capacidade exige a si mesma", () => {
    const names = new Set<string>(CAPABILITIES.map((c) => c.name));
    for (const c of requiring) {
      for (const r of c.requires ?? []) {
        expect(names.has(r)).toBe(true);
        expect(r).not.toBe(c.name);
      }
    }
  });

  it("as capacidades que mostram a lista de membros exigem Ver membros, e as outras não exigem nada", () => {
    expect(requiring.map((c) => c.name).sort()).toEqual(
      ["bans:manage", "members:edit", "referrals:reverse", "referrals:view", "requests:review", "withdrawals:open"].sort(),
    );
    for (const c of requiring) expect(c.requires).toEqual(["members:view"]);
  });

  it("cada conjunto pronto cumpre os próprios requisitos, e a união também", () => {
    expect(capabilityRequirementErrors(CAPABILITY_SETS.caller)).toEqual([]);
    expect(capabilityRequirementErrors(CAPABILITY_SETS.staff)).toEqual([]);
    expect(capabilityRequirementErrors([...CAPABILITY_SETS.caller, ...CAPABILITY_SETS.staff])).toEqual([]);
  });

  it("recusa com o rótulo das duas pontas, em português", () => {
    expect(capabilityRequirementErrors(["bans:manage"])).toEqual(['"Banir membros" precisa também de "Ver membros".']);
    expect(capabilityRequirementErrors(["bans:manage", "members:view"])).toEqual([]);
  });

});

describe("quem chega à fila de saques e à Central, uma capacidade de cada vez (AC7, TASK-052.03)", () => {
  it.each(["withdrawals:approve", "withdrawals:reject", "withdrawals:pay"])("%s sozinha abre a fila", (name) => {
    expect(canSeeWithdrawalQueue(holding(name))).toBe(true);
  });

  it("nenhuma capacidade de saque, nem a de abrir um saque por outro, não abre a fila", () => {
    expect(canSeeWithdrawalQueue(holding("withdrawals:open", "members:view", "wallets:view"))).toBe(false);
    expect(canSeeWithdrawalQueue(member)).toBe(false);
  });

  it("quem só divide (splits:manage) abre a Central sem poder criar evento", () => {
    const ability = holding("splits:manage");
    expect(canOpenEventCentral(ability)).toBe(true);
    expect(ability.can("create", "Event")).toBe(false);
  });

  it("quem conduz os próprios eventos abre a Central, e quem não conduz nem divide não abre", () => {
    expect(canOpenEventCentral(holding("events:run"))).toBe(true);
    expect(canOpenEventCentral(holding("splits:paid-in-game"))).toBe(false);
    expect(canOpenEventCentral(member)).toBe(false);
  });
});
