import { describe, expect, it } from "vitest";
import { buildBlacklistAlertView, type BlacklistAlertHit } from "./blacklist-alert.js";

const hit = (over: Partial<BlacklistAlertHit> = {}): BlacklistAlertHit => ({
  entryName: "Fulano",
  publicText: null,
  identifier: { kind: "game_nick", value: "FulanoJogo" },
  ...over,
});

describe("aviso da blacklist (TASK-114.04, BL5)", () => {
  it("menciona quem sem notificar: menção com snowflake, e o que fez em português", () => {
    const view = buildBlacklistAlertView({ trigger: "join", discordId: "123456789012345678", hits: [hit()], panelUrl: null });
    expect(view.fields.find((f) => f.name === "Quem")?.value).toBe("<@123456789012345678>");
    expect(view.fields.find((f) => f.name === "O que fez")?.value).toBe("Entrou no servidor");
  });

  it("diz por qual identificador coincidiu, com o rótulo em português", () => {
    const view = buildBlacklistAlertView({
      trigger: "nick",
      discordId: "1",
      hits: [hit({ identifier: { kind: "discord_handle", value: "fulano.arroba" } })],
      panelUrl: null,
    });
    const entry = view.fields.find((f) => f.name === "Entrada: Fulano");
    expect(entry?.value).toContain("Coincidiu por @ do Discord: fulano.arroba");
  });

  it("mostra o texto do mural quando a entrada tem, e não inventa quando não tem", () => {
    const view = buildBlacklistAlertView({
      trigger: "signup",
      discordId: "1",
      hits: [hit({ publicText: "Taxa não paga" }), hit({ entryName: "Beltrano", publicText: null })],
      panelUrl: null,
    });
    expect(view.fields.find((f) => f.name === "Entrada: Fulano")?.value).toContain("Texto do mural: Taxa não paga");
    expect(view.fields.find((f) => f.name === "Entrada: Beltrano")?.value).not.toContain("Texto do mural");
  });

  it("escapa markdown e menção no texto digitado, para o aviso não abrir link nem notificar", () => {
    const view = buildBlacklistAlertView({
      trigger: "join",
      discordId: "1",
      hits: [hit({ entryName: "@everyone *x*", identifier: { kind: "game_nick", value: "a_b" } })],
      panelUrl: null,
    });
    const field = view.fields.find((f) => f.name.startsWith("Entrada:"))!;
    expect(field.name).not.toContain("@everyone *");
    expect(field.name).toContain("\\*");
    expect(field.value).toContain("a\\_b");
  });

  it("cita o link do painel quando há PUBLIC_URL, sem barra dupla", () => {
    const view = buildBlacklistAlertView({ trigger: "join", discordId: "1", hits: [hit()], panelUrl: "https://painel.exemplo.com/" });
    expect(view.description).toBe("Painel: https://painel.exemplo.com/admin/blacklist");
  });

  it("sem PUBLIC_URL o aviso não tem link, e com mais de cinco coincidências diz quantas ficaram de fora", () => {
    const hits = Array.from({ length: 7 }, (_, i) => hit({ entryName: `Entrada ${i}` }));
    const view = buildBlacklistAlertView({ trigger: "join", discordId: "1", hits, panelUrl: null });
    expect(view.description).toBe("E mais 2 coincidência(s) na blacklist.");
    expect(view.fields.filter((f) => f.name.startsWith("Entrada:"))).toHaveLength(5);
  });

  it("nunca tem botões e usa a cor do mural", () => {
    const view = buildBlacklistAlertView({ trigger: "join", discordId: "1", hits: [hit()], panelUrl: null });
    expect(view.buttons).toEqual([]);
    expect(view.color).toBe(0xc0392b);
  });
});
