import { CAPABILITY_SETS } from "./capabilities.js";
import { describe, expect, it } from "vitest";
import { asSubject, canManageAnyEvent, canReadAnyWallet, defineAbilityFor, type Action, type SubjectType } from "./permissions.js";
import type { Role } from "./roles.js";

/** Capacidades que os conjuntos caller e staff davam antes (TASK-052.02): o teste monta a pessoa com elas. */
const capsOf = (roles: readonly string[]): string[] => roles.flatMap((r) => (r === "caller" || r === "staff" ? [...CAPABILITY_SETS[r]] : []));

const ME = "u-me";
const OTHER = "u-other";

type Case = [Action, SubjectType, "own" | "other" | "type", Record<Role, boolean>];

const yes = { member: true, caller: true, staff: true, admin: true };
const matrix: Case[] = [
  // carteira e saques
  ["read", "Wallet", "own", yes],
  ["read", "Wallet", "other", { member: false, caller: false, staff: true, admin: true }],
  ["create", "Withdrawal", "type", yes],
  ["read", "Withdrawal", "own", yes],
  ["read", "Withdrawal", "other", { member: false, caller: false, staff: true, admin: true }],
  ["approve", "Withdrawal", "other", { member: false, caller: false, staff: true, admin: true }],
  ["reject", "Withdrawal", "other", { member: false, caller: false, staff: true, admin: true }],
  ["settle", "Withdrawal", "other", { member: false, caller: false, staff: true, admin: true }],
  // eventos
  ["read", "Event", "type", yes],
  ["join", "Event", "other", yes],
  ["create", "Event", "type", { member: false, caller: true, staff: true, admin: true }],
  ["start", "Event", "own", { member: false, caller: true, staff: true, admin: true }],
  ["start", "Event", "other", { member: false, caller: false, staff: true, admin: true }],
  ["cancel", "Event", "own", { member: false, caller: true, staff: true, admin: true }],
  ["distribute", "Event", "own", { member: false, caller: true, staff: true, admin: true }],
  ["distribute", "Event", "other", { member: false, caller: false, staff: true, admin: true }],
  ["update", "EventTemplate", "type", { member: false, caller: false, staff: true, admin: true }],
  ["read", "EventTemplate", "type", { member: false, caller: true, staff: true, admin: true }],
  ["update", "LootSplit", "type", { member: false, caller: false, staff: true, admin: true }],
  // entrada e papéis
  ["create", "MemberRequest", "type", yes],
  ["read", "MemberRequest", "own", yes],
  ["read", "MemberRequest", "other", { member: false, caller: false, staff: true, admin: true }],
  ["approve", "MemberRequest", "type", { member: false, caller: false, staff: true, admin: true }],
  ["update", "UserRole", "type", { member: false, caller: false, staff: false, admin: true }],
  ["read", "UserRole", "type", { member: false, caller: false, staff: false, admin: true }],
  // gestão de usuários (TASK-047, G3): staff alcança as quatro capacidades da ficha do membro.
  ["read", "MemberProfile", "type", { member: false, caller: false, staff: true, admin: true }],
  ["update", "MemberProfile", "type", { member: false, caller: false, staff: true, admin: true }],
];

function target(subjectType: SubjectType, who: "own" | "other" | "type") {
  if (who === "type" || subjectType === "all") return subjectType;
  const id = who === "own" ? ME : OTHER;
  if (subjectType === "Event") return asSubject("Event", { ownerId: id });
  if (subjectType === "Wallet" || subjectType === "Withdrawal" || subjectType === "MemberRequest") return asSubject(subjectType, { userId: id });
  return subjectType;
}

describe("matriz papel x permissão (Q13)", () => {
  const roles: Role[] = ["member", "caller", "staff", "admin"];
  for (const [action, subjectType, who, expected] of matrix) {
    for (const role of roles) {
      // member é base de todo usuário logado; papel extra soma.
      const userRoles: Role[] = role === "member" ? ["member"] : ["member", role];
      it(`${role} ${expected[role] ? "pode" : "não pode"} ${action} ${subjectType} (${who})`, () => {
        const ability = defineAbilityFor({ id: ME, roles: userRoles, capabilities: capsOf(userRoles) });
        expect(ability.can(action, target(subjectType, who))).toBe(expected[role]);
      });
    }
  }

  it("usuário sem papel não pode nada", () => {
    const ability = defineAbilityFor({ id: ME, roles: [], capabilities: capsOf([]) });
    expect(ability.can("read", "Event")).toBe(false);
    expect(ability.can("read", asSubject("Wallet", { userId: ME }))).toBe(false);
  });

  it("papéis se somam: caller + staff tem regras dos dois", () => {
    const ability = defineAbilityFor({ id: ME, roles: ["member", "caller", "staff"], capabilities: capsOf(["member", "caller", "staff"]) });
    expect(ability.can("start", asSubject("Event", { ownerId: OTHER }))).toBe(true);
    expect(ability.can("update", "UserRole")).toBe(false);
  });

  /**
   * A fronteira que a TASK-047 precisa manter de pé: a staff gere a ficha do membro, mas `MemberProfile`
   * não lhe dá nada sobre papéis. Se alguém um dia trocar o subject de `/admin/users` por `MemberProfile`,
   * ou der `UserRole` à staff para "simplificar", este teste cai antes do deploy.
   */
  it("MemberProfile da staff não vaza para papéis nem afrouxa o banimento (TASK-047)", () => {
    const staff = defineAbilityFor({ id: ME, roles: ["member", "staff"], capabilities: capsOf(["member", "staff"]) });
    expect(staff.can("manage", "MemberProfile")).toBe(true);
    // Papéis continuam fora: é a porta que criaria outro admin.
    expect(staff.can("read", "UserRole")).toBe(false);
    expect(staff.can("update", "UserRole")).toBe(false);
    expect(staff.can("manage", "UserRole")).toBe(false);
    expect(staff.can("manage", "all")).toBe(false);
    // Banimento segue no subject próprio; a hierarquia de quem pode ser banido é do serviço (TASK-050).
    expect(staff.can("ban", "Ban")).toBe(true);
  });
});

/**
 * Extrato geral (TASK-099): `read Wallet` sozinho é verdadeiro para member e caller (regra própria), então
 * o gate de carteira alheia tem que perguntar com um dono vazio. Este teste prova que só staff e admin passam.
 */
describe("canReadAnyWallet (TASK-099)", () => {
  it("só staff e admin enxergam carteira de qualquer pessoa", () => {
    expect(canReadAnyWallet(defineAbilityFor({ id: ME, roles: ["member"], capabilities: capsOf(["member"]) }))).toBe(false);
    expect(canReadAnyWallet(defineAbilityFor({ id: ME, roles: ["member", "caller"], capabilities: capsOf(["member", "caller"]) }))).toBe(false);
    expect(canReadAnyWallet(defineAbilityFor({ id: ME, roles: ["member", "staff"], capabilities: capsOf(["member", "staff"]) }))).toBe(true);
    expect(canReadAnyWallet(defineAbilityFor({ id: ME, roles: ["member", "admin"], capabilities: capsOf(["member", "admin"]) }))).toBe(true);
  });

  it("capacidade wallets:view concede o acesso sem ser staff", () => {
    expect(canReadAnyWallet(defineAbilityFor({ id: ME, roles: ["member"], capabilities: ["wallets:view"] }))).toBe(true);
  });
});

describe("canManageAnyEvent (TASK-093: quem adiciona quem não está na call)", () => {
  it("é de quem gere qualquer evento (staff e admin), nunca de quem só conduz os próprios", () => {
    expect(canManageAnyEvent(defineAbilityFor({ id: ME, roles: ["member"], capabilities: capsOf(["member"]) }))).toBe(false);
    expect(canManageAnyEvent(defineAbilityFor({ id: ME, roles: ["member", "caller"], capabilities: capsOf(["member", "caller"]) }))).toBe(false);
    expect(canManageAnyEvent(defineAbilityFor({ id: ME, roles: ["member", "staff"], capabilities: capsOf(["member", "staff"]) }))).toBe(true);
    expect(canManageAnyEvent(defineAbilityFor({ id: ME, roles: ["member", "admin"], capabilities: capsOf(["member", "admin"]) }))).toBe(true);
    // Caller que também é staff vale como staff: a permissão vem do papel staff, não do nome do papel caller.
    expect(canManageAnyEvent(defineAbilityFor({ id: ME, roles: ["member", "caller", "staff"], capabilities: capsOf(["member", "caller", "staff"]) }))).toBe(true);
  });
});
