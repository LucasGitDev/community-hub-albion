import { describe, expect, it } from "vitest";
import type { BlacklistEntryView } from "@albion-hub/shared";
import { autocompleteName, formatConsultaReply } from "./blacklist-command.js";

const entry = (over: Partial<BlacklistEntryView> = {}): BlacklistEntryView => ({
  id: "00000000-0000-4000-8000-000000000001",
  displayName: "Fulano",
  publicText: null,
  internalNote: "nota de teste",
  origin: "manual",
  active: true,
  linkedUser: null,
  identifiers: [{ id: "i1", kind: "game_nick", value: "FulanoJogo", active: true }],
  createdAt: "2026-12-01T00:00:00.000Z",
  createdBy: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
  removedAt: null,
  removedBy: null,
  ...over,
});

describe("texto do /blacklist (TASK-114.04, BL8)", () => {
  it("consulta mostra nome, identificadores ativos, mural e nota, com markdown escapado", () => {
    const text = formatConsultaReply([entry({ displayName: "*Negrito*", publicText: "Não paga", identifiers: [{ id: "i1", kind: "game_nick", value: "A_B", active: true }, { id: "i2", kind: "discord_id", value: "1", active: false }] })]);
    expect(text).toContain("**\\*Negrito\\***");
    expect(text).toContain("Identificadores: nick do jogo: A\\_B");
    expect(text).not.toContain("id do Discord");
    expect(text).toContain("Mural: Não paga");
    expect(text).toContain("Nota interna: nota de teste");
  });

  it("sem mural ou nota, diz nenhum/nenhuma", () => {
    const text = formatConsultaReply([entry({ publicText: null, internalNote: null })]);
    expect(text).toContain("Mural: nenhum");
    expect(text).toContain("Nota interna: nenhuma");
  });

  it("entrada com todos os textos no máximo aparece cortada, nunca some da resposta", () => {
    const text = formatConsultaReply([entry({ displayName: "Longa", publicText: "*".repeat(500), internalNote: "😀_".repeat(1000) })]);
    expect(text).toContain("**Longa**");
    expect(text).toContain("Nota interna: 😀");
    expect(text).not.toContain("não couberam");
    expect(Array.from(text).length).toBeLessThanOrEqual(2000);
  });

  it("resposta longa corta por bloco e diz quantas ficaram de fora", () => {
    const many = Array.from({ length: 40 }, (_, i) => entry({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, displayName: `Pessoa ${i} ${"x".repeat(80)}` }));
    const text = formatConsultaReply(many);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).toMatch(/E mais \d+ entrada\(s\) que não couberam/);
  });

  it("nome longo nas sugestões do autocomplete cabe em 100 caracteres", () => {
    expect(autocompleteName({ displayName: "a".repeat(150) })).toHaveLength(100);
    expect(autocompleteName({ displayName: "  Curto  " })).toBe("Curto");
  });
});
