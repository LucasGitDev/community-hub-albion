import { describe, expect, it } from "vitest";
import { EVENT_STATUSES, EVENT_PARTY_SIZE_MAX, eventRoleSlotsSchema, roleSlotsEditable, roleSlotsFrozenError, roleSlotsIncreaseEffect, roleSlotsReductionError } from "./index.js";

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
