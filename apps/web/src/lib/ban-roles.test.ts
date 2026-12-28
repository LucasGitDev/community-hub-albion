import type { BanRoleView } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import { BAN_ROLE_PENDING_REASON, banOutcomeCopy, banRoleReportState, banRoleSummary, pluralCargos, splitBanRoles, unbanRolesText } from "./ban-roles";

const removed = (name: string): BanRoleView => ({ roleId: `r-${name}`, name, status: "removed", reason: null });
const kept = (name: string, reason = "O Discord recusou: o bot não tem permissão para tirar este cargo."): BanRoleView => ({ roleId: `r-${name}`, name, status: "not_removed", reason });
const pending = (name: string): BanRoleView => ({ roleId: `r-${name}`, name, status: "not_removed", reason: BAN_ROLE_PENDING_REASON });

describe("splitBanRoles", () => {
  it("separa tirados, não saíram e ainda não tentados, mantendo o motivo de cada um", () => {
    const split = splitBanRoles([removed("Diretoria"), kept("Impulsionador", "Cargo de integração"), pending("Guilda")]);
    expect(split.removed.map((r) => r.name)).toEqual(["Diretoria"]);
    expect(split.kept).toEqual([kept("Impulsionador", "Cargo de integração")]);
    expect(split.pending.map((r) => r.name)).toEqual(["Guilda"]);
  });
});

describe("banRoleReportState", () => {
  it("sem cargo guardado é unverified, e nunca complete (banido antigo não vira 'sem cargos')", () => {
    expect(banRoleReportState([])).toBe("unverified");
  });
  it("pendente tem prioridade sobre não saiu: a passada ainda não terminou", () => {
    expect(banRoleReportState([kept("A"), pending("B")])).toBe("in_progress");
  });
  it("algum não saiu, e nada pendente, é partial", () => {
    expect(banRoleReportState([removed("A"), kept("B")])).toBe("partial");
  });
  it("tudo tirado é complete", () => {
    expect(banRoleReportState([removed("A"), removed("B")])).toBe("complete");
  });
});

describe("banRoleSummary e pluralCargos", () => {
  it("conta tirados, não saíram e ainda não tentados com plural certo", () => {
    expect(banRoleSummary([removed("A"), removed("B"), kept("C"), pending("D")])).toBe("2 tirados · 1 não saiu · 1 ainda não tentado");
    expect(banRoleSummary([removed("A"), kept("B"), kept("C")])).toBe("1 tirado · 2 não saíram");
  });
  it("singular e plural de cargos", () => {
    expect(pluralCargos(1)).toBe("1 cargo");
    expect(pluralCargos(15)).toBe("15 cargos");
  });
});

describe("banOutcomeCopy", () => {
  it("tudo saiu, depois de banir: título de sucesso, sem tentar de novo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "ban", roles: [removed("A"), removed("B")], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "success", title: "Fulano foi banido. Todos os cargos saíram", retry: false, refresh: false });
    expect(copy?.body).toBe("2 cargos tirados no Discord.");
  });

  it("algum cargo não saiu: aviso, diz que o banimento vale e oferece tentar de novo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "ban", roles: [removed("A"), kept("B")], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "warning", title: "Fulano foi banido, mas alguns cargos não saíram", retry: true, refresh: false });
    expect(copy?.body).toContain("O banimento já vale");
  });

  it("passada que continua em segundo plano: pendente, mostra o que já saiu e oferece atualizar", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "ban", roles: [removed("A"), pending("B")], outcome: "in_progress" });
    expect(copy).toMatchObject({ tone: "pending", refresh: true, retry: false });
    expect(copy?.title).toContain("ainda estão sendo tirados");
    expect(copy?.body).toContain("1 cargo já saiu");
  });

  it("Discord indisponível antes de qualquer cargo: aviso com a frase da API, banimento continua valendo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "ban", roles: [], outcome: "discord_unavailable", message: "Discord indisponível: nenhum cargo foi tirado nesta tentativa." });
    expect(copy).toMatchObject({ tone: "warning", retry: true });
    expect(copy?.body).toContain("Discord indisponível");
    expect(copy?.body).toContain("O banimento já vale mesmo assim.");
  });

  it("nova tentativa sem cargo para tirar: diz isso sem prometer nada", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "retry", roles: [], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "success", body: "O Discord não tinha cargo para tirar.", retry: false });
  });

  it("banido sem resposta nova e sem cargo guardado: não anuncia nada (o texto de 'não verificado' é outro)", () => {
    expect(banOutcomeCopy({ name: "Fulano", mode: "retry", roles: [], outcome: null })).toBeNull();
  });

  it("retry usa o texto de quem já estava banido: 'continua valendo', não 'foi banido'", () => {
    const copy = banOutcomeCopy({ name: "Fulano", mode: "retry", roles: [kept("B")], outcome: "completed" });
    expect(copy?.title).toBe("Alguns cargos de Fulano não saíram");
    expect(copy?.body).toContain("O banimento continua valendo");
  });
});

describe("unbanRolesText", () => {
  it("lista o que foi tirado, para devolver", () => {
    expect(unbanRolesText({ removedRoles: [removed("A")], hadStoredRoles: true })).toBe("Devolva no Discord este cargo, se a pessoa deve ter.");
    expect(unbanRolesText({ removedRoles: [removed("A"), removed("B")], hadStoredRoles: true })).toBe("Devolva no Discord estes cargos, se a pessoa deve ter.");
  });
  it("sem cargo guardado não fala em lista vazia nem afirma que não tinha cargo", () => {
    const texto = unbanRolesText({ removedRoles: [], hadStoredRoles: false });
    expect(texto).toContain("Não há cargos guardados");
    expect(texto).not.toMatch(/não tinha|sem cargo/i);
  });
  it("com cargo guardado e nenhum tirado, diz exatamente isso", () => {
    expect(unbanRolesText({ removedRoles: [], hadStoredRoles: true })).toBe("Nenhum cargo foi tirado neste banimento.");
  });
});
