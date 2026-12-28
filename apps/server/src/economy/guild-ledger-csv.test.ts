import type { GuildLedgerEntryDto } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import { csvDateTime, csvText, guildLedgerCsvFilename, guildLedgerCsvLine, guildLedgerCsvPreamble } from "./guild-ledger-csv.js";

const base: GuildLedgerEntryDto = {
  id: "11111111-2222-4333-8444-555555555555",
  person: { id: "p", name: "Alfa" },
  amount: "-1500",
  currency: "silver",
  kind: "withdrawal",
  referenceType: "withdrawal",
  referenceId: "w",
  event: null,
  reversalOf: null,
  reversedBy: null,
  memo: null,
  author: null,
  createdAt: "2026-03-10T02:59:59.000Z",
};

describe("neutralização de fórmula (TASK-099)", () => {
  it.each([
    ["=HYPERLINK(\"http://x\")", "\"'=HYPERLINK(\"\"http://x\"\")\""],
    ["+1", "'+1"],
    ["-soma", "'-soma"],
    ["@ola", "'@ola"],
    [" +1", "' +1"],
    ["   =cmd", "'   =cmd"],
    ["\u0001=x", "'\u0001=x"],
    ["\t=x", "'\t=x"],
    ["\u200B=x", "'\u200B=x"],
    ["\u200D+1", "'\u200D+1"],
    ["\u2060-soma", "'\u2060-soma"],
    ["\uFEFF@ola", "'\uFEFF@ola"],
    ["\uFF1D1+1", "'\uFF1D1+1"],
    ["\uFF0B1", "'\uFF0B1"],
    ["\uFF0D1", "'\uFF0D1"],
    ["\uFF20ola", "'\uFF20ola"],
  ])("prefixa %j", (input, expected) => {
    expect(csvText(input)).toBe(expected);
  });

  it("primeiro caractere tab, CR ou LF também ganha o apóstrofo", () => {
    expect(csvText("\tnome")).toBe("'\tnome");
    expect(csvText("\rnome")).toBe("\"'\rnome\"");
    expect(csvText("\nnome")).toBe("\"'\nnome\"");
  });

  it("texto comum e nulo passam como estão", () => {
    expect(csvText("Maria")).toBe("Maria");
    expect(csvText("Prata de split")).toBe("Prata de split");
    expect(csvText(null)).toBe("");
    expect(csvText(undefined)).toBe("");
  });

  it("aspas, ponto e vírgula e quebra de linha: campo entre aspas, aspas internas dobradas", () => {
    expect(csvText('ele disse "oi"')).toBe('"ele disse ""oi"""');
    expect(csvText("a;b")).toBe('"a;b"');
    expect(csvText("linha 1\nlinha 2")).toBe('"linha 1\nlinha 2"');
  });

  it("nome que começa com fórmula e tem ponto e vírgula sai protegido e entre aspas", () => {
    expect(csvText('=HYPERLINK("http://x";"clique")')).toBe('"\'=HYPERLINK(""http://x"";""clique"")"');
  });

  it("valor negativo é número e não ganha apóstrofo", () => {
    const line = guildLedgerCsvLine({ ...base, amount: "-1500" });
    expect(line.split(";")[4]).toBe("-1500");
  });

  it("nome, evento, descrição e autor passam pela proteção; id e valor não", () => {
    const line = guildLedgerCsvLine({
      ...base,
      person: { id: "p", name: "=cmd" },
      event: { id: "e", name: "+evento", code: "ABC" },
      memo: "@desc",
      author: { id: "a", name: "-autor" },
    });
    const cols = line.replace(/\r\n$/, "").split(";");
    expect(cols[1]).toBe("'=cmd");
    expect(cols[5]).toBe("'+evento");
    expect(cols[6]).toBe("'@desc");
    expect(cols[7]).toBe("'-autor");
  });
});

describe("formato do CSV (TASK-099)", () => {
  it("o início do arquivo é BOM, cabeçalho em português e CRLF", () => {
    expect(guildLedgerCsvPreamble()).toBe("\uFEFFData;Pessoa;Tipo;Moeda;Valor;Evento;Descrição;Autor;Id;Estorno de;Estornado por\r\n");
  });

  it("linha termina em CRLF, com 11 colunas separadas por ponto e vírgula, tipo e moeda em rótulo", () => {
    const line = guildLedgerCsvLine(base);
    expect(line.endsWith("\r\n")).toBe(true);
    const cols = line.slice(0, -2).split(";");
    expect(cols).toHaveLength(11);
    expect(cols[2]).toBe("Saque");
    expect(cols[3]).toBe("Prata");
    expect(cols[4]).toBe("-1500");
    expect(cols[7]).toBe("Sistema");
  });

  it("data no horário de Brasília (2026-03-10 02:59:59 UTC é 23:59:59 do dia 9)", () => {
    expect(csvDateTime(new Date("2026-03-10T02:59:59Z"))).toBe("09/03/2026 23:59:59");
    expect(csvDateTime(new Date("2026-03-10T03:00:00Z"))).toBe("10/03/2026 00:00:00");
  });

  it("autor da manutenção aparece como Manutenção, e estorno mostra os dois ids", () => {
    const line = guildLedgerCsvLine({
      ...base,
      referenceType: "manual",
      referenceId: "maintenance",
      reversalOf: "aaaa",
      reversedBy: "bbbb",
    });
    const cols = line.slice(0, -2).split(";");
    expect(cols[7]).toBe("Manutenção");
    expect(cols[9]).toBe("aaaa");
    expect(cols[10]).toBe("bbbb");
  });

  it("nome do arquivo leva o período e nada do texto do usuário", () => {
    expect(guildLedgerCsvFilename({ from: "2026-03-01", to: "2026-03-31" })).toBe("extrato-guilda_2026-03-01_a_2026-03-31.csv");
    expect(guildLedgerCsvFilename({}, new Date("2026-03-10T02:59:59Z"))).toBe("extrato-guilda_inicio_a_2026-03-09.csv");
  });
});
