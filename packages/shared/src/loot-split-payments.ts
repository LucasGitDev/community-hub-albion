import type { LootSplitDto, LootSplitPaymentDto } from "./loot-split.js";

/**
 * Quem recebeu numa leva confirmada (TASK-097). Vive no shared porque a aba Acerto e a página de levas
 * (TASK-103) somam os mesmos números: uma regra, duas telas.
 * Cada entrada é **um crédito**: quem participou e também é o
 * caller aparece duas vezes (a parte dele e a taxa com sobra), porque são dois pagamentos e cada um se
 * desfaz por si.
 */
export interface Recipient {
  key: string;
  userId: string;
  nick: string;
  /** Taxa e sobra do caller, em vez de participação. */
  ownerCut: boolean;
  amount: bigint;
  payment: LootSplitPaymentDto | null;
}

export function recipientsOf(split: LootSplitDto): Recipient[] {
  const people: Recipient[] = split.lines
    .filter((line) => line.userId !== null && BigInt(line.amount) > 0n)
    .map((line) => ({
      key: line.id,
      userId: line.userId!,
      nick: line.nick ?? `Discord ${line.discordUserId.slice(-4)}`,
      ownerCut: false,
      amount: BigInt(line.amount),
      payment: line.payment,
    }));
  const cut = split.ownerCut;
  if (cut)
    people.push({ key: "owner-cut", userId: cut.userId, nick: cut.nick ?? "Caller do evento", ownerCut: true, amount: BigInt(cut.amount), payment: cut.payment });
  return people;
}

/** Continua valendo como pago no jogo: marcado e não desfeito. */
export const isPaidInGame = (r: Recipient): boolean => r.payment !== null && r.payment.reversal === null;

/** Total e gente distinta de um grupo: a mesma pessoa com dois créditos conta uma vez. */
export const groupTotals = (list: readonly Recipient[]) => ({
  silver: list.reduce((sum, r) => sum + r.amount, 0n),
  people: new Set(list.map((r) => r.userId)).size,
});

export const peopleText = (n: number): string => (n === 1 ? "1 pessoa" : `${n} pessoas`);
