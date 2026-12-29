import { describe, expect, it } from "vitest";
import { NICK_SYNC_ACTION_LABELS, NICK_SYNC_REASONS, nickSyncOutcomeText, nickSyncPendingText, nickSyncReasonMessage, nickSyncResultsText, nickSyncSentence } from "./nick-sync.js";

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
  it("aplicado, banido e nada a aplicar têm textos próprios, sem dois-pontos em cadeia", () => {
    expect(nickSyncOutcomeText("applied")).toBe("aplicado");
    expect(nickSyncOutcomeText("banned")).toBe("não dado porque a conta está banida");
    expect(nickSyncOutcomeText("skipped")).toBe("nada a aplicar");
    expect(nickSyncOutcomeText("timeout")).toBe("O Discord demorou para responder. Tente de novo");
  });
});

describe("pontuação do texto composto (TASK-106, ajuste 2)", () => {
  it("toda mensagem de motivo termina com um único ponto e nunca tem dois pontos seguidos no fim", () => {
    for (const reason of NICK_SYNC_REASONS) {
      const msg = nickSyncReasonMessage(reason);
      expect(msg).toMatch(/[^.]\.$/);
      expect(msg).not.toContain("..");
      expect(nickSyncSentence(msg)).toBe(msg);
    }
  });

  it("nickSyncSentence fecha a frase com um ponto só, sem repetir o que já tem", () => {
    expect(nickSyncSentence("Apelido aplicado")).toBe("Apelido aplicado.");
    expect(nickSyncSentence("Apelido aplicado.")).toBe("Apelido aplicado.");
    expect(nickSyncSentence("Apelido aplicado!")).toBe("Apelido aplicado.");
    expect(nickSyncSentence("Apelido aplicado...  ")).toBe("Apelido aplicado.");
  });

  it("resultado por ação vira frases soltas, sem parênteses e sem dois-pontos", () => {
    const text = nickSyncResultsText([
      { action: "nickname", outcome: "applied" },
      { action: "member_role", outcome: "banned" },
    ]);
    expect(text).toBe("Apelido aplicado. Cargo Membro não dado porque a conta está banida.");
    expect(text).not.toMatch(/[():]/);
  });

  it("motivo entra na frase da ação, com o ponto do motivo e nenhum outro depois", () => {
    expect(nickSyncResultsText([{ action: "member_role", outcome: "timeout" }])).toBe(
      "Cargo Membro não aplicado. O Discord demorou para responder. Tente de novo.",
    );
    expect(nickSyncResultsText([{ action: "nickname", outcome: "skipped" }])).toBe("Apelido sem nada a aplicar.");
  });

  it("pendências que sobraram viram frases no mesmo formato, sem parênteses", () => {
    const text = nickSyncPendingText([
      { action: "nickname", reason: "guild_owner", reasonMessage: nickSyncReasonMessage("guild_owner") },
    ]);
    expect(text).toBe(
      "Apelido não aplicado. A pessoa é dona do servidor: o Discord não deixa o bot mudar o apelido dela. Mude à mão no Discord e clique em Tentar de novo.",
    );
    expect(text).not.toContain("..");
  });
});
