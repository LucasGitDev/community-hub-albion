import { describe, expect, it } from "vitest";
import { entryTitle, lastSplit, monthEarnings } from "./wallet";
import { parseTheme } from "./theme";

const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();

const silver = { currency: "silver" as const };

const entries = [
  { ...silver, kind: "split_payout" as const, amount: 1_000n, createdAt: at(2026, 8, 2) },
  { ...silver, kind: "split_fee" as const, amount: -100n, createdAt: at(2026, 8, 3) },
  { ...silver, kind: "withdrawal" as const, amount: -500n, createdAt: at(2026, 8, 4) },
  { ...silver, kind: "reversal" as const, amount: -1_000n, createdAt: at(2026, 8, 5) },
  { ...silver, kind: "split_payout" as const, amount: 2_000n, createdAt: at(2026, 8, 6) },
  { ...silver, kind: "split_payout" as const, amount: 9_999n, createdAt: at(2026, 7, 30) },
  // Buffunfa no meio do extrato: conta de prata nenhuma pode somar isto (F6-1).
  { currency: "buffunfa" as const, kind: "split_payout" as const, amount: 340n, createdAt: at(2026, 8, 7) },
];

describe("monthEarnings", () => {
  it("soma splits do mês, desconta taxa e estorno e ignora saque", () => {
    expect(monthEarnings(entries, new Date(2026, 8, 15))).toEqual({ total: 1_900n, splits: 2 });
  });
  it("desfazer um saque não vira ganho do mês (TASK-097)", () => {
    const undone = { ...silver, kind: "reversal" as const, referenceType: "withdrawal" as const, amount: 500n, createdAt: at(2026, 8, 8) };
    expect(monthEarnings([...entries, undone], new Date(2026, 8, 15)).total).toBe(1_900n);
  });
  it("não soma Buffunfa no ganho de prata, mesmo ela sendo split (F6-1)", () => {
    expect(monthEarnings(entries, new Date(2026, 8, 15)).total).toBe(1_900n);
    expect(monthEarnings([{ currency: "buffunfa" as const, kind: "split_payout" as const, amount: 340n, createdAt: at(2026, 8, 7) }], new Date(2026, 8, 15))).toEqual({
      total: 0n,
      splits: 0,
    });
  });
  it("leva estornada não conta como split recebido, mas o estorno continua no total (TASK-098)", () => {
    const estornada = [
      { ...silver, id: "c1", kind: "split_payout" as const, amount: 700n, createdAt: at(2026, 8, 9) },
      { ...silver, id: "r1", kind: "reversal" as const, reversalOf: "c1", amount: -700n, createdAt: at(2026, 8, 10), referenceType: "loot_split" as const },
    ];
    expect(monthEarnings([...entries, ...estornada], new Date(2026, 8, 15))).toEqual({ total: 1_900n, splits: 2 });
  });
  it("mês sem lançamento dá zero", () => {
    expect(monthEarnings(entries, new Date(2026, 5, 1))).toEqual({ total: 0n, splits: 0 });
  });
});

describe("lastSplit", () => {
  it("pega o split mais recente e ignora taxa, saque e estorno", () => {
    expect(lastSplit(entries)?.amount).toBe(2_000n);
  });
  it("último split é o de prata: a Buffunfa mais nova não rouba o lugar (F6-1)", () => {
    expect(lastSplit(entries)?.amount).toBe(2_000n);
  });
  it("split estornado não é o último recebido (TASK-098)", () => {
    const list = [
      { ...silver, id: "a", kind: "split_payout" as const, amount: 100n, createdAt: at(2026, 8, 1) },
      { ...silver, id: "b", kind: "split_payout" as const, amount: 900n, createdAt: at(2026, 8, 2) },
      { ...silver, id: "r", kind: "reversal" as const, reversalOf: "b", amount: -900n, createdAt: at(2026, 8, 3) },
    ];
    expect(lastSplit(list)?.amount).toBe(100n);
  });
  it("sem split retorna null", () => {
    expect(lastSplit([entries[2]!])).toBeNull();
  });
});

describe("entryTitle", () => {
  it("usa o rótulo PT-BR do tipo de lançamento", () => {
    expect(entryTitle("split_payout")).toBe("Pagamento de split");
    expect(entryTitle("reversal")).toBe("Estorno");
  });
});

describe("parseTheme", () => {
  it("só light explícito vira claro; resto é o padrão escuro", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme(null)).toBe("dark");
    expect(parseTheme("b")).toBe("dark");
  });
});
