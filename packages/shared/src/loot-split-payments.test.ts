import type { LootSplitDto, LootSplitPaymentDto } from "./loot-split.js";
import { describe, expect, it } from "vitest";
import { groupTotals, isPaidInGame, peopleText, recipientsOf } from "./loot-split-payments.js";

const payment = (amount: string, reversed = false): LootSplitPaymentDto => ({
  withdrawalId: `w-${amount}`,
  amount,
  markedByNick: "Caller",
  markedAt: "2026-09-01T12:00:00.000Z",
  reversal: reversed ? { byNick: "Staff", at: "2026-09-02T12:00:00.000Z", reason: "engano" } : null,
});

const line = (id: string, userId: string | null, amount: string, p: LootSplitPaymentDto | null) =>
  ({ id, userId, nick: userId, discordUserId: `00${id}`, amount, payment: p }) as LootSplitDto["lines"][number];

const split = {
  lines: [line("1", "dono", "500", payment("500")), line("2", "ana", "300", payment("300", true)), line("3", "bia", "200", null), line("4", null, "0", null), line("5", "zero", "0", null)],
  ownerCut: { userId: "dono", nick: "Dono", amount: "100", payment: payment("100") },
} as LootSplitDto;

describe("quem recebeu na leva confirmada (TASK-097)", () => {
  const all = recipientsOf(split);

  it("lista só quem teve crédito, com a taxa do caller como um pagamento à parte", () => {
    expect(all.map((r) => [r.key, r.amount, r.ownerCut])).toEqual([
      ["1", 500n, false],
      ["2", 300n, false],
      ["3", 200n, false],
      ["owner-cut", 100n, true],
    ]);
  });

  it("desfeito volta para o grupo da carteira, e cada pessoa conta uma vez por grupo", () => {
    expect(groupTotals(all.filter(isPaidInGame))).toEqual({ silver: 600n, people: 1 });
    expect(groupTotals(all.filter((r) => !isPaidInGame(r)))).toEqual({ silver: 500n, people: 2 });
    expect([peopleText(1), peopleText(2)]).toEqual(["1 pessoa", "2 pessoas"]);
  });

  it("leva sem taxa nem nick ainda lista as pessoas", () => {
    const bare = { lines: [{ ...line("9", "u", "10", null), nick: null }], ownerCut: null } as unknown as LootSplitDto;
    expect(recipientsOf(bare)).toMatchObject([{ nick: "Discord 009", payment: null }]);
  });
});
