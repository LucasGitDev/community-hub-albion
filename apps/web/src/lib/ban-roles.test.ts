import { BAN_ROLE_PENDING_REASON, type BanRoleView } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import { banOutcomeCopy, banRoleReportState, banRoleSummary, pluralCargos, rolesAfterRetry, splitBanRoles, unbanRolesText, UNBAN_ROLES_WARNING } from "./ban-roles";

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
  it("sem cargo guardado é unverified, nunca complete", () => {
    expect(banRoleReportState([])).toBe("unverified");
  });
  it("pendente tem prioridade sobre não saiu", () => {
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
  it("usa singular e plural em cada contagem (item 14)", () => {
    expect(banRoleSummary([removed("A"), removed("B"), kept("C"), pending("D")])).toBe("2 cargos tirados · 1 cargo não saiu · 1 cargo ainda não tentado");
    expect(banRoleSummary([removed("A"), kept("B"), kept("C")])).toBe("1 cargo tirado · 2 cargos não saíram");
    expect(banRoleSummary([removed("A")])).toBe("1 cargo tirado");
    expect(banRoleSummary([pending("A"), pending("B")])).toBe("2 cargos ainda não tentados");
  });
  it("singular e plural de cargos", () => {
    expect(pluralCargos(1)).toBe("1 cargo");
    expect(pluralCargos(15)).toBe("15 cargos");
  });
});

describe("banOutcomeCopy", () => {
  it("tudo saiu, depois de banir: sucesso, sem tentar de novo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [removed("A"), removed("B")], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "success", title: "Fulano foi banido. Todos os cargos saíram", retry: false, refresh: false });
    expect(copy?.body).toBe("2 cargos tirados no Discord.");
  });

  it("um só cargo tirado usa singular", () => {
    expect(banOutcomeCopy({ name: "Fulano", source: "ban", roles: [removed("A")], outcome: "completed" })?.body).toBe("1 cargo tirado no Discord.");
  });

  it("algum cargo não saiu: aviso, diz que o banimento vale e oferece tentar de novo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [removed("A"), kept("B")], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "warning", title: "Fulano foi banido, mas alguns cargos não saíram", retry: true, refresh: false });
    expect(copy?.body).toContain("O banimento já vale");
  });

  it("passada em andamento, vinda da resposta: diz que continua e oferece atualizar, sem tentar de novo", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [removed("A"), pending("B")], outcome: "in_progress" });
    expect(copy).toMatchObject({ tone: "pending", refresh: true, retry: false });
    expect(copy?.title).toContain("ainda estão sendo tirados");
    expect(copy?.body).toContain("1 cargo já saiu");
  });

  it("lista aberta com cargo pendente: não afirma que continua rodando, e oferece atualizar e tentar de novo (item 1)", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "list", roles: [removed("A"), pending("B")], outcome: null });
    expect(copy).toMatchObject({ tone: "warning", refresh: true, retry: true });
    expect(copy?.title).toBe("Fulano: há cargos sem resultado");
    expect(copy?.body).not.toMatch(/continua|em segundo plano/);
  });

  it("'Atualizar' que não mudou nada: mesmo aviso, sem dizer que continua (item 1)", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [removed("A"), pending("B")], outcome: "in_progress", stale: true });
    expect(copy).toMatchObject({ tone: "warning", refresh: true, retry: true });
    expect(copy?.title).toContain("não mudou");
    expect(copy?.body).not.toMatch(/continua|em segundo plano/);
  });

  it("em andamento sem lista (roles vazio): Atualizar existe (item 5)", () => {
    expect(banOutcomeCopy({ name: "Fulano", source: "ban", roles: [], outcome: "in_progress" })).toMatchObject({ tone: "pending", refresh: true });
  });

  it("lista aberta com tudo resolvido não gera texto de resultado", () => {
    expect(banOutcomeCopy({ name: "Fulano", source: "list", roles: [removed("A")], outcome: null })).toBeNull();
    expect(banOutcomeCopy({ name: "Fulano", source: "list", roles: [kept("A")], outcome: null })).toBeNull();
  });

  it("Discord indisponível antes de qualquer cargo: aviso com a frase da API", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [], outcome: "discord_unavailable", message: "Discord indisponível: nenhum cargo foi tirado nesta tentativa." });
    expect(copy).toMatchObject({ tone: "warning", retry: true });
    expect(copy?.body).toContain("Discord indisponível");
    expect(copy?.body).toContain("O banimento já vale mesmo assim.");
  });

  it("fora do servidor: tom neutro, texto próprio, tentar de novo como opção (item 6)", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "ban", roles: [], outcome: "not_in_guild", message: "Fora do servidor." });
    expect(copy).toMatchObject({ tone: "neutral", retry: true, refresh: false });
    expect(copy?.title).toBe("Fulano foi banido. Fora do servidor, sem cargos para tirar");
    expect(copy?.body).toContain("Se a pessoa voltar");
  });

  it("sem cargo guardado, sem resposta nova: nada é anunciado", () => {
    expect(banOutcomeCopy({ name: "Fulano", source: "retry", roles: [], outcome: null })).toBeNull();
  });

  it("nova tentativa sem cargo para tirar: sem prometer nada", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "retry", roles: [], outcome: "completed" });
    expect(copy).toMatchObject({ tone: "success", body: "O Discord não tinha cargo para tirar.", retry: false });
  });

  it("retry usa 'continua valendo', não 'foi banido'", () => {
    const copy = banOutcomeCopy({ name: "Fulano", source: "retry", roles: [kept("B")], outcome: "completed" });
    expect(copy?.title).toBe("Alguns cargos de Fulano não saíram");
    expect(copy?.body).toContain("O banimento continua valendo");
  });
});

describe("unbanRolesText e aviso", () => {
  it("lista o que foi tirado, para devolver", () => {
    expect(unbanRolesText({ removedRoles: [removed("A")], hadStoredRoles: true })).toBe("Devolva no Discord este cargo, se a pessoa deve ter.");
    expect(unbanRolesText({ removedRoles: [removed("A"), removed("B")], hadStoredRoles: true })).toBe("Devolva no Discord estes cargos, se a pessoa deve ter.");
  });
  it("sem cargo guardado não fala em lista vazia nem afirma que não tinha cargo (item 5 e 3)", () => {
    const texto = unbanRolesText({ removedRoles: [], hadStoredRoles: false });
    expect(texto).toContain("Não há cargos guardados");
    expect(texto).not.toMatch(/não tinha|sem cargo/i);
  });
  it("o aviso não repete 'devolva' (item 14)", () => {
    expect(UNBAN_ROLES_WARNING).not.toMatch(/devolv/i);
  });
});

describe("rolesAfterRetry", () => {
  it("usa os cargos da resposta quando ela traz algum (item 2)", () => {
    expect(rolesAfterRetry([removed("A")], [pending("B")])).toEqual([removed("A")]);
  });
  it("resposta vazia mantém a lista que já havia, em vez de zerar", () => {
    expect(rolesAfterRetry([], [kept("B")])).toEqual([kept("B")]);
  });
});
