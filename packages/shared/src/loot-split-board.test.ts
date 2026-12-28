import type { LootSplitDto, LootSplitPaymentDto } from "./loot-split.js";
import { describe, expect, it } from "vitest";
import { parseLootSplitBoardQuery, pendingAppliesTo, confirmedAppliesTo, summarizeLootSplit, encodeLootSplitBoardCursor } from "./loot-split-board.js";

const EVENT = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const CURSOR_ID = "33333333-3333-4333-8333-333333333333";

describe("filtros da página de levas (TASK-103, AC4)", () => {
  it("sem nenhum filtro: todas as situações, 50 por página", () => {
    const parsed = parseLootSplitBoardQuery({});
    expect(parsed).toEqual({ ok: true, query: { eventId: undefined, userId: undefined, from: undefined, to: undefined, situation: "all", cursor: undefined, limit: 50 } });
  });

  it("aceita UUID em maiúscula e normaliza para minúsculas", () => {
    const parsed = parseLootSplitBoardQuery({ eventId: EVENT.toUpperCase(), userId: ANA.toUpperCase() });
    expect(parsed.ok && parsed.query.eventId).toBe(EVENT);
    expect(parsed.ok && parsed.query.userId).toBe(ANA);
  });

  it("recusa filtro desconhecido, repetido, situação inválida e evento que não é UUID", () => {
    expect(parseLootSplitBoardQuery({ evento: EVENT })).toEqual({ ok: false, error: 'Filtro desconhecido: "evento".' });
    expect(parseLootSplitBoardQuery({ eventId: [EVENT, EVENT] })).toEqual({ ok: false, error: 'Filtro repetido: "eventId".' });
    expect(parseLootSplitBoardQuery({ situation: "quitada" })).toEqual({ ok: false, error: expect.stringContaining("Situação inválida") });
    expect(parseLootSplitBoardQuery({ eventId: "abc" })).toEqual({ ok: false, error: "Evento inválido." });
    expect(parseLootSplitBoardQuery({ userId: "abc" })).toEqual({ ok: false, error: "Pessoa inválida." });
  });

  it("período: dia de calendário que existe, e início não depois do fim", () => {
    expect(parseLootSplitBoardQuery({ from: "2026-02-30" }).ok).toBe(false);
    expect(parseLootSplitBoardQuery({ from: "2026-12-10", to: "2026-12-01" })).toEqual({ ok: false, error: "A data inicial é depois da data final." });
    const ok = parseLootSplitBoardQuery({ from: "2026-12-01", to: "2026-12-01" });
    expect(ok.ok && [ok.query.from, ok.query.to]).toEqual(["2026-12-01", "2026-12-01"]);
  });

  it("limite de 1 a 200; texto numérico vira número", () => {
    expect(parseLootSplitBoardQuery({ limit: "200" }).ok).toBe(true);
    expect(parseLootSplitBoardQuery({ limit: "201" })).toEqual({ ok: false, error: "O limite vai de 1 a 200." });
    expect(parseLootSplitBoardQuery({ limit: "0" })).toEqual({ ok: false, error: "O limite vai de 1 a 200." });
    expect(parseLootSplitBoardQuery({ limit: "abc" })).toEqual({ ok: false, error: "O limite vai de 1 a 200." });
  });

  it("cursor malformado é 400; cursor que volta do próprio servidor decodifica", () => {
    expect(parseLootSplitBoardQuery({ cursor: "lixo" })).toEqual({ ok: false, error: "Cursor inválido." });
    expect(parseLootSplitBoardQuery({ cursor: "2026-12-01T10:00:00.000Z|nao-e-uuid" })).toEqual({ ok: false, error: "Cursor inválido." });
    expect(parseLootSplitBoardQuery({ cursor: "|" + CURSOR_ID })).toEqual({ ok: false, error: "Cursor inválido." });
    const cursor = encodeLootSplitBoardCursor({ createdAt: new Date("2026-12-01T10:00:00.123Z"), id: CURSOR_ID });
    const parsed = parseLootSplitBoardQuery({ cursor });
    expect(parsed.ok && parsed.query.cursor).toEqual({ createdAt: new Date("2026-12-01T10:00:00.123Z"), id: CURSOR_ID });
  });
});

describe("a fila e as levas não se misturam (AC4)", () => {
  it("a fila só responde a 'todas' ou 'a fechar', e nunca com pessoa", () => {
    expect(pendingAppliesTo({ situation: "all" })).toBe(true);
    expect(pendingAppliesTo({ situation: "pending" })).toBe(true);
    expect(pendingAppliesTo({ situation: "confirmed" })).toBe(false);
    expect(pendingAppliesTo({ situation: "all", userId: ANA })).toBe(false);
  });

  it("as levas respondem a tudo menos a situação 'a fechar'", () => {
    expect(confirmedAppliesTo({ situation: "pending" })).toBe(false);
    expect(confirmedAppliesTo({ situation: "paid_undone" })).toBe(true);
  });
});

const payment = (amount: string, reversed = false): LootSplitPaymentDto => ({
  withdrawalId: `w-${amount}`,
  amount,
  markedByNick: "Caller",
  markedAt: "2026-12-01T12:00:00.000Z",
  reversal: reversed ? { byNick: "Staff", at: "2026-12-02T12:00:00.000Z", reason: "engano" } : null,
});

const line = (id: string, userId: string | null, amount: string, p: LootSplitPaymentDto | null) =>
  ({ id, userId, nick: userId, discordUserId: `00${id}`, amount, payment: p }) as LootSplitDto["lines"][number];

const reversal = { byNick: "Staff", at: "2026-12-03T12:00:00.000Z", reason: "leva errada" };

/** Leva com dono (taxa 100), duas pessoas, uma com pago desfeito e uma sem conta. */
const split = (over: Partial<LootSplitDto> = {}): LootSplitDto =>
  ({
    id: "s",
    status: "confirmed",
    totalSilver: "1000",
    lines: [line("1", "dono", "500", payment("500")), line("2", "ana", "300", payment("300", true)), line("3", "bia", "200", null), line("4", null, "0", null)],
    ownerCut: { userId: "dono", nick: "Dono", amount: "100", payment: payment("100") },
    reversal: null,
    ...over,
  }) as LootSplitDto;

describe("resumo da leva, com as contas da aba Acerto (AC2, AC6)", () => {
  it("quem foi pago no jogo, quanto ficou na carteira e o pago desfeito", () => {
    const s = summarizeLootSplit(split());
    // Pago no jogo: dono (500 + 100 da taxa, mas gente distinta conta uma vez). Ana está desfeita.
    expect(s.paidInGame).toEqual({ people: 1, silver: "600" });
    // Carteira: Ana (300, desfeita) e Bia (200). O dono sai do bolo porque o pagamento dele vale.
    expect(s.inWallet).toEqual({ people: 2, silver: "500" });
    expect(s.paidUndoneCount).toBe(1);
    expect(s.situation).toBe("paid_undone");
  });

  it("leva sem pago desfeito fica 'confirmed'", () => {
    const s = summarizeLootSplit(split({ lines: [line("1", "ana", "300", null)], ownerCut: null }));
    expect(s.situation).toBe("confirmed");
    expect(s.paidUndoneCount).toBe(0);
    expect(s.inWallet).toEqual({ people: 1, silver: "300" });
  });

  it("leva estornada zera a carteira e o pago no jogo, e ganha de pago desfeito", () => {
    const s = summarizeLootSplit(split({ reversal }));
    expect(s.situation).toBe("reversed");
    expect(s.paidInGame).toEqual({ people: 0, silver: "0" });
    expect(s.inWallet).toEqual({ people: 0, silver: "0" });
    // Os pagos que o estorno desfez continuam contados como desfeitos.
    expect(s.paidUndoneCount).toBe(1);
  });
});
