import { describe, expect, it } from "vitest";
import { banRoleAuditReason, planBanRoleRemoval, SKIP_HIERARCHY, SKIP_INTEGRATION, SKIP_NO_PERMISSION, SKIP_OWNER, type MemberRolesSnapshot } from "./ban-role-removal.js";
import { describeRoleRemovalError, isUnknownMember } from "./discord-errors.js";

const base: MemberRolesSnapshot = {
  isOwner: false,
  botCanManageRoles: true,
  botTopPosition: 10,
  roles: [
    { id: "r-membro", name: "Membro", position: 3, managed: false },
    { id: "r-alta", name: "Diretoria", position: 9, managed: false },
    { id: "r-bot", name: "Bot", position: 10, managed: true },
    { id: "r-boost", name: "Impulsionador", position: 1, managed: true },
  ],
};

/**
 * Regra da remoção no banimento (TASK-113, BL1). Cada caso fixa uma recusa do Discord que o bot precisa
 * saber antes de chamar a API, com o motivo que a tela mostra.
 */
describe("planBanRoleRemoval (TASK-113)", () => {
  it("tenta tirar os cargos que o bot alcança, do mais alto para o mais baixo", () => {
    const plan = planBanRoleRemoval({ ...base, roles: [base.roles[0]!, base.roles[1]!] });
    expect(plan.map((p) => [p.roleName, p.skipReason])).toEqual([
      ["Diretoria", null],
      ["Membro", null],
    ]);
  });

  it("cargo gerenciado por integração não sai, inclusive o do impulsionador, mesmo com o bot acima", () => {
    const plan = planBanRoleRemoval(base);
    expect(plan.find((p) => p.roleName === "Impulsionador")?.skipReason).toBe(SKIP_INTEGRATION);
    expect(plan.find((p) => p.roleName === "Bot")?.skipReason).toBe(SKIP_INTEGRATION);
  });

  it("cargo igual ou acima do mais alto do bot não sai; abaixo, sai", () => {
    const plan = planBanRoleRemoval({ ...base, roles: [{ id: "a", name: "Igual", position: 10, managed: false }, { id: "b", name: "Abaixo", position: 9, managed: false }] });
    expect(plan.find((p) => p.roleName === "Igual")?.skipReason).toBe(SKIP_HIERARCHY);
    expect(plan.find((p) => p.roleName === "Abaixo")?.skipReason).toBeNull();
  });

  it("dono do servidor: nenhum cargo é tentado, todos com o motivo do dono", () => {
    const plan = planBanRoleRemoval({ ...base, isOwner: true });
    expect(plan.every((p) => p.skipReason !== null)).toBe(true);
    expect(plan.find((p) => p.roleName === "Membro")?.skipReason).toBe(SKIP_OWNER);
  });

  it("sem Gerenciar Cargos, nenhum cargo comum sai; o de integração continua com o motivo da integração", () => {
    const plan = planBanRoleRemoval({ ...base, botCanManageRoles: false });
    expect(plan.find((p) => p.roleName === "Membro")?.skipReason).toBe(SKIP_NO_PERMISSION);
    expect(plan.find((p) => p.roleName === "Impulsionador")?.skipReason).toBe(SKIP_INTEGRATION);
  });

  it("sem cargos, a lista é vazia (nada a tirar não é erro)", () => {
    expect(planBanRoleRemoval({ ...base, roles: [] })).toEqual([]);
  });
});

describe("motivo de auditoria e erros do Discord (TASK-113)", () => {
  it("o motivo leva o prefixo em português e cabe no limite de 512 do Discord", () => {
    expect(banRoleAuditReason("roubou o loot")).toBe("Banido no painel: roubou o loot");
    expect(banRoleAuditReason("x".repeat(500))).toHaveLength(512);
  });

  it("erro 10007 é 'fora do servidor'; os demais viram frase curta sem variável de ambiente", () => {
    expect(isUnknownMember({ code: 10007 })).toBe(true);
    expect(isUnknownMember({ code: 50013 })).toBe(false);
    expect(describeRoleRemovalError({ code: 50013 })).toContain("permissão");
    expect(describeRoleRemovalError({ code: 50013 })).not.toContain("DISCORD_");
    expect(describeRoleRemovalError(new Error("socket hang up"))).toBe("O Discord falhou ao tirar o cargo. Tente de novo.");
  });
});
