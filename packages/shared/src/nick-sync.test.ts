import { describe, expect, it } from "vitest";
import { NICK_SYNC_ACTION_LABELS, NICK_SYNC_REASONS, nickSyncOutcomeText, nickSyncReasonMessage } from "./nick-sync.js";

describe("falha de sincronização do nick no Discord (TASK-106)", () => {
  it("cada motivo tem texto em português, sem variável de ambiente nem nome de config", () => {
    for (const reason of NICK_SYNC_REASONS) {
      const message = nickSyncReasonMessage(reason);
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toMatch(/[A-Z_]{5,}/);
      expect(message).not.toMatch(/DISCORD_|GUILD_ID/);
    }
  });

  it("o motivo de permissão cita o que a staff confere (apelido, cargos e hierarquia)", () => {
    expect(nickSyncReasonMessage("bot_permission")).toMatch(/Gerenciar Apelidos/);
    expect(nickSyncReasonMessage("bot_permission")).toMatch(/abaixo/);
  });

  it("os rótulos das ações são os nomes que a tela mostra", () => {
    expect(NICK_SYNC_ACTION_LABELS).toEqual({ nickname: "Apelido", member_role: "Cargo Membro" });
  });
});

describe("resultado da nova tentativa, dito sem enfeitar (TASK-106, ajuste 3)", () => {
  it("aplicado, banido e nada a aplicar têm textos próprios; motivo usa a frase do motivo", () => {
    expect(nickSyncOutcomeText("applied")).toBe("aplicado");
    expect(nickSyncOutcomeText("banned")).toBe("não dado: conta banida");
    expect(nickSyncOutcomeText("skipped")).toBe("nada a aplicar");
    expect(nickSyncOutcomeText("timeout")).toBe(nickSyncReasonMessage("timeout"));
  });
});
