import { describe, expect, it } from "vitest";
import { MAINTENANCE_LEDGER_REFERENCE } from "@albion-hub/shared";
import { buildSaldoEmbed, formatSaldoEntry, SALDO_COMMAND, SALDO_REPLIES, type SaldoEntryInput } from "./saldo-command.js";

const entry = (over: Partial<SaldoEntryInput> = {}): SaldoEntryInput => ({
  amount: 1000n,
  currency: "silver",
  kind: "split_payout",
  referenceType: "loot_split",
  referenceId: "split-1",
  createdAt: new Date("2030-05-01T17:30:00.000Z"),
  ...over,
});

const field = (embed: ReturnType<typeof buildSaldoEmbed>, name: string) => embed.fields.find((f) => f.name === name)?.value;

describe("/saldo (TASK-107): texto e montagem", () => {
  it("é um comando sem opções: só o nome e a descrição (AC#2, sem consulta de terceiros)", () => {
    expect(SALDO_COMMAND.name).toBe("saldo");
    expect(SALDO_COMMAND.description.length).toBeLessThanOrEqual(100);
  });

  it("mostra prata disponível, reservada em saque e Buffunfa, cada uma com a moeda (AC#1)", () => {
    const embed = buildSaldoEmbed({ silver: { available: 7000n, reserved: 3000n }, buffunfa: 340n, entries: [], publicUrl: null });
    expect(field(embed, "Prata disponível")).toBe("7.000");
    expect(field(embed, "Prata reservada em saque")).toBe("3.000");
    expect(field(embed, "Buffunfa")).toBe("340 BUF");
  });

  it("sem lançamento: uma frase no lugar da lista (AC#1)", () => {
    const embed = buildSaldoEmbed({ silver: { available: 0n, reserved: 0n }, buffunfa: 0n, entries: [], publicUrl: null });
    expect(field(embed, "Últimos lançamentos")).toBe(SALDO_REPLIES.noEntries);
  });

  it("linha do extrato: data em Brasília, rótulo da origem, sinal e moeda (AC#1)", () => {
    // 17:30 UTC é 14:30 em Brasília (UTC-3, sem horário de verão desde 2019).
    expect(formatSaldoEntry(entry())).toBe("01/05/2030 14:30 · Pagamento de split · +1.000");
    expect(formatSaldoEntry(entry({ amount: -340n, currency: "buffunfa", kind: "entry_fee", referenceType: "event", referenceId: null }))).toBe(
      "01/05/2030 14:30 · Taxa de entrada · -340 BUF",
    );
  });

  it("lançamento da manutenção usa o rótulo de ajuste do painel, sem nota nem autor", () => {
    const line = formatSaldoEntry(entry({ kind: "adjustment", referenceType: MAINTENANCE_LEDGER_REFERENCE.type, referenceId: MAINTENANCE_LEDGER_REFERENCE.id }));
    expect(line).toContain("Ajuste da manutenção");
  });

  it("lista até cinco lançamentos já recebidos na ordem do extrato, e cabe no limite de campo do Discord (AC#1)", () => {
    const entries = Array.from({ length: 5 }, (_, i) => entry({ amount: BigInt(i + 1) * 1_000_000_000n, createdAt: new Date(Date.UTC(2030, 4, 5 - i, 12)) }));
    const embed = buildSaldoEmbed({ silver: { available: 1n, reserved: 0n }, buffunfa: 0n, entries, publicUrl: "https://painel.exemplo.com" });
    const lines = field(embed, "Últimos lançamentos")!.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain("05/05/2030");
    expect(lines[4]).toContain("01/05/2030");
    expect(field(embed, "Últimos lançamentos")!.length).toBeLessThanOrEqual(1024);
    expect(embed.fields.every((f) => f.value.length <= 1024)).toBe(true);
  });

  it("nota interna e quem lançou não entram na resposta: a linha só tem data, rótulo, sinal e valor (AC#1)", () => {
    const line = formatSaldoEntry(entry({ kind: "adjustment", referenceType: "manual", referenceId: "x" }));
    expect(line).not.toMatch(/memo|nota|Sistema|Manutenção|by|por /i);
  });

  it("PUBLIC_URL presente: a resposta cita o painel; ausente: não cita e não quebra (AC#1)", () => {
    const withUrl = buildSaldoEmbed({ silver: { available: 0n, reserved: 0n }, buffunfa: 0n, entries: [], publicUrl: "https://painel.exemplo.com" });
    expect(withUrl.description).toContain("https://painel.exemplo.com");
    const without = buildSaldoEmbed({ silver: { available: 0n, reserved: 0n }, buffunfa: 0n, entries: [], publicUrl: null });
    expect(without.description).toBeUndefined();
  });

  it("sem conta: a orientação aponta para o /registrar (AC#3)", () => {
    expect(SALDO_REPLIES.unregistered).toContain("/registrar");
  });
});
