import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseChangelog, parseInline } from "./changelog";

const SAMPLE = `# Changelog

Intro que não é versão.

## [Unreleased]

_(Entradas pendentes.)_

## [1.2.0] - 2026-11-15

### Adicionado

- Primeira feature com **negrito** e \`código\`.
- Segunda feature que quebra
  em duas linhas com \`x\`.

### Corrigido

- Correção simples.

## [1.1.0] - 2026-11-10

### Alterado

- Algo mudou.

[Unreleased]: https://example.com/compare
[1.2.0]: https://example.com/1.2.0
`;

describe("parseChangelog", () => {
  it("separa versão e data do cabeçalho e ignora a intro antes da primeira versão", () => {
    const versions = parseChangelog(SAMPLE);
    expect(versions.map((v) => [v.version, v.date])).toEqual([
      ["Unreleased", undefined],
      ["1.2.0", "2026-11-15"],
      ["1.1.0", "2026-11-10"],
    ]);
  });

  it("Unreleased sem grupos vira versão vazia (sem date)", () => {
    const [unreleased] = parseChangelog(SAMPLE);
    expect(unreleased.groups).toEqual([]);
  });

  it("agrupa os itens pelo título ### e preserva a ordem", () => {
    const [, v120] = parseChangelog(SAMPLE);
    expect(v120.groups.map((g) => g.label)).toEqual(["Adicionado", "Corrigido"]);
    expect(v120.groups[0].items).toHaveLength(2);
    expect(v120.groups[1].items).toEqual(["Correção simples."]);
  });

  it("junta linhas de continuação indentadas ao item anterior", () => {
    const [, v120] = parseChangelog(SAMPLE);
    expect(v120.groups[0].items[1]).toBe("Segunda feature que quebra em duas linhas com `x`.");
  });

  it("mantém o inline markdown no texto do item (renderizado depois por parseInline)", () => {
    const [, v120] = parseChangelog(SAMPLE);
    expect(v120.groups[0].items[0]).toBe("Primeira feature com **negrito** e `código`.");
  });

  it("ignora links de referência do rodapé e parágrafos soltos", () => {
    const versions = parseChangelog(SAMPLE);
    const all = versions.flatMap((v) => v.groups.flatMap((g) => g.items));
    expect(all.join("\n")).not.toContain("example.com");
    expect(all.join("\n")).not.toContain("Intro");
  });

  it("retorna lista vazia quando não há nenhuma versão", () => {
    expect(parseChangelog("# Só título\n\ntexto")).toEqual([]);
    expect(parseChangelog("")).toEqual([]);
  });

  it("aceita quebras de linha CRLF", () => {
    const versions = parseChangelog("## [0.1.0] - 2026-01-01\r\n\r\n### Adicionado\r\n\r\n- Item\r\n");
    expect(versions[0].groups[0].items).toEqual(["Item"]);
  });
});

describe("parseInline", () => {
  it("separa negrito, código e texto", () => {
    expect(parseInline("a **b** c `d` e")).toEqual([
      { kind: "text", value: "a " },
      { kind: "strong", value: "b" },
      { kind: "text", value: " c " },
      { kind: "code", value: "d" },
      { kind: "text", value: " e" },
    ]);
  });

  it("texto sem marcadores vira um único segmento", () => {
    expect(parseInline("simples")).toEqual([{ kind: "text", value: "simples" }]);
  });
});

describe("CHANGELOG.md real do repositório", () => {
  const real = readFileSync(new URL("../../../../CHANGELOG.md", import.meta.url), "utf8");

  it("todo item tem texto e toda versão tem data, exceto Unreleased", () => {
    const versions = parseChangelog(real);
    for (const v of versions) {
      if (v.version === "Unreleased") continue;
      expect(v.date, `versão ${v.version} sem data`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const g of v.groups) {
        for (const item of g.items) expect(item.trim(), `item vazio em ${v.version}`).not.toBe("");
      }
    }
  });

  it("tem a primeira versão e a seção Unreleased no topo", () => {
    const versions = parseChangelog(real);
    expect(versions[0].version).toBe("Unreleased");
    expect(versions.find((v) => v.version === "1.0.0")?.groups.length).toBeGreaterThan(0);
  });
});
