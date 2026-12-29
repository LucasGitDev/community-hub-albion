import { AbilityBuilder, createMongoAbility } from "@casl/ability";
import { describe, expect, it } from "vitest";
import { asSubject, defineAbilityFor, type AbilityUser, type Action, type AppAbility, type SubjectType } from "./permissions.js";
import { CAPABILITY_SETS } from "./capabilities.js";
import type { Role } from "./roles.js";

/** Capacidades que os conjuntos caller e staff davam antes: a pessoa do teste recebe as mesmas. */
const capsOf = (roles: readonly string[]): string[] => roles.flatMap((r) => (r === "caller" || r === "staff" ? [...CAPABILITY_SETS[r]] : []));

/**
 * TASK-052.01 (PF4): as capacidades não podem mudar o que ninguém já podia. A referência é a função de
 * antes do catálogo, **congelada aqui** — não atualize este bloco junto com as regras novas.
 */
function legacyAbilityFor(user: AbilityUser): AppAbility {
  const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);
  const roles = new Set(user.roles);
  const own = { userId: user.id };

  if (roles.size > 0) {
    can("read", "Wallet", own);
    can("create", "Withdrawal");
    can("read", "Withdrawal", own);
    can(["read", "join"], "Event");
    can("create", "MemberRequest");
    can("read", "MemberRequest", own);
    can("read", "ShopItem");
    can("create", "ShopOrder");
    can("read", "ShopOrder", own);
    can("cancel", "ShopOrder", own);
  }

  if (roles.has("caller")) {
    can("create", "Event");
    can(["update", "start", "finish", "cancel", "archive", "distribute"], "Event", { ownerId: user.id });
    can("read", ["EventTemplate", "LootSplit"]);
  }

  if (roles.has("staff")) {
    can("manage", ["Event", "EventTemplate", "LootSplit", "MemberRequest"]);
    can("read", ["Wallet", "Withdrawal"]);
    // Extrato da guilda: antes era `read Wallet` sem condição; agora é o subject GuildLedger (TASK-052.02, item 10).
    can("read", "GuildLedger");
    can(["approve", "reject", "settle"], "Withdrawal");
    can("createFor", "Withdrawal");
    can("ban", "Ban");
    can("manage", "MemberProfile");
    can("manage", "ShopItem");
    can(["read", "fulfill", "cancel"], "ShopOrder");
    can(["read", "reverse"], "Referral");
  }

  if (roles.has("admin")) {
    can("manage", "all");
  }

  return build();
}

const ACTIONS = Object.keys({
  manage: 1, read: 1, create: 1, update: 1, delete: 1, join: 1, start: 1, finish: 1, cancel: 1, archive: 1,
  distribute: 1, approve: 1, reject: 1, settle: 1, ban: 1, fulfill: 1, reverse: 1, createFor: 1,
} satisfies Record<Action, 1>) as Action[];

const SUBJECTS = Object.keys({
  all: 1, Wallet: 1, Withdrawal: 1, Event: 1, EventTemplate: 1, LootSplit: 1, MemberRequest: 1, UserRole: 1,
  Ban: 1, MemberProfile: 1, ShopItem: 1, ShopOrder: 1, Referral: 1, InGamePayment: 1, Blacklist: 1, GuildLedger: 1, Settings: 1,
} satisfies Record<SubjectType, 1>) as SubjectType[];

const ME = "u-me";
const WHO = ["type", "own", "other"] as const;

/** O objeto leva os dois campos de dono, então qualquer condição de regra tem o que comparar. */
function target(subject: SubjectType, who: (typeof WHO)[number]) {
  if (who === "type" || subject === "all") return subject;
  const id = who === "own" ? ME : "u-other";
  return asSubject(subject, { userId: id, ownerId: id } as never) as Parameters<AppAbility["can"]>[1];
}

const table = (ability: AppAbility): string[] =>
  ACTIONS.flatMap((action) => SUBJECTS.flatMap((subject) => WHO.map((who) => `${action} ${subject} ${who} ${ability.can(action, target(subject, who))}`)));

/**
 * A única diferença permitida: `InGamePayment` é um subject que não existia (PF10). Marcar pago no jogo
 * saía de `distribute`, que caller e staff têm; agora é capacidade própria, presente nos dois conjuntos.
 */
const NEW_ROWS = WHO.map((who) => `create InGamePayment ${who} true`);
/**
 * TASK-114.01 (BL8): o subject `Blacklist` é novo. Staff ganha tudo nele (`manage`); admin já tinha, por
 * `manage all`. Membro e caller não ganham nada.
 */
const BLACKLIST_ROWS = ACTIONS.flatMap((action) => WHO.map((who) => `${action} Blacklist ${who} true`));

const PROFILES: [string, Role[], readonly string[]][] = [
  ["sem papel", [], []],
  ["membro", ["member"], []],
  ["só caller", ["caller"], NEW_ROWS],
  ["membro + caller", ["member", "caller"], NEW_ROWS],
  ["só staff", ["staff"], [...NEW_ROWS, ...BLACKLIST_ROWS]],
  ["membro + staff", ["member", "staff"], [...NEW_ROWS, ...BLACKLIST_ROWS]],
  ["membro + caller + staff", ["member", "caller", "staff"], [...NEW_ROWS, ...BLACKLIST_ROWS]],
  ["só admin", ["admin"], []],
  ["membro + admin", ["member", "admin"], []],
  ["todos os papéis", ["member", "caller", "staff", "admin"], []],
];

describe("equivalência com as permissões de antes do catálogo (TASK-052.01, AC#2)", () => {
  it.each(PROFILES)("%s: só ganha o que está listado", (_name, roles, gained) => {
    const user: AbilityUser = { id: ME, roles, capabilities: capsOf(roles) };
    const before = table(legacyAbilityFor(user));
    const after = table(defineAbilityFor(user));
    expect(after).toHaveLength(ACTIONS.length * SUBJECTS.length * WHO.length);
    const changed = after.filter((row, i) => row !== before[i]);
    // `manage InGamePayment` continua falso: só `create` foi concedido.
    expect(changed.sort()).toEqual([...gained].sort());
  });
});
