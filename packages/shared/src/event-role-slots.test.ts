import { describe, expect, it } from "vitest";
import { BUFFUNFA_ROLE_MAX, EVENT_ROLES_LIMIT, EVENT_STATUSES, EVENT_PARTY_SIZE_MAX, MAX_EVENT_ROLE_BUTTONS, eventRoleAddSchema, eventRoleRenameSchema, eventRoleSlotsSchema, roleLimitError, roleNameKey, roleRemoveBlockedError, roleSlotsEditable, roleSlotsFrozenError, roleSlotsIncreaseEffect, roleSlotsReductionError } from "./index.js";

describe("vagas de role depois de criado o evento (TASK-091, ME1 a ME5)", () => {
  it("muda em rascunho, aberto, fechado e em andamento; o resto recusa", () => {
    const editable = EVENT_STATUSES.filter((s) => roleSlotsEditable(s));
    expect(editable).toEqual(["draft", "open", "closed", "running"]);
    for (const status of ["finished", "cancelled", "archived"] as const) {
      expect(roleSlotsEditable(status)).toBe(false);
      expect(roleSlotsFrozenError(status)).toMatch(/^O evento está .+: as vagas não mudam mais\.$/);
    }
  });

  it("a frase de recusa diz o estado em português", () => {
    expect(roleSlotsFrozenError("finished")).toBe("O evento está finalizado: as vagas não mudam mais.");
    expect(roleSlotsFrozenError("cancelled")).toBe("O evento está cancelado: as vagas não mudam mais.");
    expect(roleSlotsFrozenError("archived")).toBe("O evento está arquivado: as vagas não mudam mais.");
  });

  describe("schema do corpo", () => {
    it.each([1, 5, EVENT_PARTY_SIZE_MAX])("aceita %i vagas (inteiro entre 1 e o teto do template)", (slots) => {
      expect(eventRoleSlotsSchema.safeParse({ slots }).success).toBe(true);
    });

    it.each([
      ["zero", 0],
      ["negativo", -1],
      ["fracionado", 2.5],
      ["acima do teto", EVENT_PARTY_SIZE_MAX + 1],
      ["texto", "3"],
      ["ausente", undefined],
    ])("recusa %s", (_nome, slots) => {
      expect(eventRoleSlotsSchema.safeParse({ slots }).success).toBe(false);
    });

    it("o teto por role é o do template, não um número novo", () => {
      expect(EVENT_PARTY_SIZE_MAX).toBe(300);
      const issue = eventRoleSlotsSchema.safeParse({ slots: 301 });
      expect(issue.success ? "" : issue.error.issues[0]?.message).toBe("Vagas vai até 300.");
    });
  });

  describe("mensagem de redução abaixo dos confirmados", () => {
    it("plural: diz quantos precisam sair antes", () => {
      expect(roleSlotsReductionError({ roleName: "Tank", slots: 3, confirmed: 5 })).toBe("Não dá para reduzir para 3: há 5 confirmados em Tank. Tire 2 antes.");
    });

    it("singular: confirmado no singular e o número de quem sai", () => {
      expect(roleSlotsReductionError({ roleName: "Healer", slots: 1, confirmed: 2 })).toBe("Não dá para reduzir para 1: há 2 confirmados em Healer. Tire 1 antes.");
    });
  });

  describe("efeito de aumentar, dito antes de salvar", () => {
    it("aberto com espera: promove quem cabe", () => {
      expect(roleSlotsIncreaseEffect({ status: "open", added: 2, waiting: 3 })).toBe("2 da espera entram.");
      expect(roleSlotsIncreaseEffect({ status: "closed", added: 1, waiting: 3 })).toBe("1 da espera entra.");
    });

    it("sobra vaga quando a espera é menor que o aumento", () => {
      expect(roleSlotsIncreaseEffect({ status: "open", added: 3, waiting: 1 })).toBe("1 da espera entra. Sobram 2 vagas livres.");
      expect(roleSlotsIncreaseEffect({ status: "open", added: 2, waiting: 1 })).toBe("1 da espera entra. Sobra 1 vaga livre.");
    });

    it("sem espera, a vaga só fica livre", () => {
      expect(roleSlotsIncreaseEffect({ status: "open", added: 2, waiting: 0 })).toBe("Ninguém na espera: a vaga fica livre.");
      expect(roleSlotsIncreaseEffect({ status: "draft", added: 1, waiting: 0 })).toBe("A vaga fica livre.");
    });

    it("em andamento ninguém entra sozinho (ME5), mesmo com espera", () => {
      expect(roleSlotsIncreaseEffect({ status: "running", added: 2, waiting: 3 })).toBe("Ninguém entra sozinho com o evento em andamento.");
    });

    it("não aumentar não tem efeito a anunciar", () => {
      expect(roleSlotsIncreaseEffect({ status: "open", added: 0, waiting: 3 })).toBeNull();
      expect(roleSlotsIncreaseEffect({ status: "open", added: -1, waiting: 3 })).toBeNull();
    });
  });
});

describe("roles do evento já criado (TASK-092)", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  it("aceita role do catálogo ou nome livre, nunca os dois nem nenhum", () => {
    expect(eventRoleAddSchema.safeParse({ roleId: uuid, slots: 2 }).success).toBe(true);
    expect(eventRoleAddSchema.safeParse({ name: "Guilda", slots: 2, buffunfaValue: "40" }).success).toBe(true);
    expect(eventRoleAddSchema.safeParse({ roleId: uuid, name: "Guilda", slots: 2 }).success).toBe(false);
    expect(eventRoleAddSchema.safeParse({ slots: 2 }).success).toBe(false);
  });

  it("prêmio acima do teto do sistema e nome vazio são recusados", () => {
    expect(eventRoleAddSchema.safeParse({ name: "Guilda", slots: 1, buffunfaValue: String(BUFFUNFA_ROLE_MAX + 1n) }).success).toBe(false);
    expect(eventRoleRenameSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(eventRoleRenameSchema.safeParse({ name: "  Cura  " })).toMatchObject({ success: true, data: { name: "Cura" } });
  });

  it("compara nome sem caixa e sem espaço nas pontas", () => {
    expect(roleNameKey("  Healer ")).toBe(roleNameKey("healer"));
    expect(roleNameKey("Healer Dois")).not.toBe(roleNameKey("Healer"));
  });

  it("diz quantas pessoas mover antes de remover", () => {
    expect(roleRemoveBlockedError({ roleName: "Tank", active: 1 })).toBe("Há 1 pessoa em Tank. Mova essa pessoa para outra role antes de remover.");
    expect(roleRemoveBlockedError({ roleName: "Tank", active: 3 })).toBe("Há 3 pessoas em Tank. Mova essas 3 pessoas para outra role antes de remover.");
  });

  it("limite de roles é o de botões do embed", () => {
    expect(EVENT_ROLES_LIMIT).toBe(MAX_EVENT_ROLE_BUTTONS);
    expect(roleLimitError()).toContain(String(EVENT_ROLES_LIMIT));
  });
});
