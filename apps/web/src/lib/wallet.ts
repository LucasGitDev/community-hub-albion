import { LEDGER_ENTRY_KIND_LABELS, type Currency, type LedgerEntryKind, type LedgerReferenceType } from "@albion-hub/shared";

/**
 * Leitura do extrato real do ledger (TASK-031). Tudo em bigint: valor nunca vira float (Q20).
 *
 * Desde a TASK-056 o extrato tem duas moedas (F6-1), e **estas contas são de prata**: loot split paga
 * prata, e somar Buffunfa aqui daria um número que não existe. Por isso as duas funções filtram a moeda
 * em vez de confiar em quem chama — é exatamente o esquecimento que a decisão previu.
 *
 * Os tipos são os do ledger (`packages/shared/src/ledger.ts`): `split_payout` credita a parte do membro,
 * `split_fee` debita a taxa do evento, `withdrawal` é o débito do saque aprovado, `reversal` é a correção
 * de um lançamento e `adjustment` é o acerto manual da staff.
 */
interface Entry {
  id?: string;
  kind: LedgerEntryKind;
  currency: Currency;
  amount: bigint;
  createdAt: string;
  referenceType?: LedgerReferenceType | null;
  reversalOf?: string | null;
}

/** Linha do extrato que veio de uma divisão de loot (o ganho do membro, não a taxa). */
const isSplit = (e: Entry) => e.kind === "split_payout";

/** Ids dos lançamentos que já têm estorno na lista. Um crédito de split assim não é divisão recebida (TASK-098). */
const reversedIds = (entries: Entry[]): Set<string> => new Set(entries.map((e) => e.reversalOf).filter((id): id is string => !!id));

/** Crédito de split que ainda vale: ganho do membro e não estornado (a leva estornada deixou de valer). */
const isLiveSplit = (e: Entry, reversed: Set<string>) => isSplit(e) && !(e.id && reversed.has(e.id));

const SILVER: Currency = "silver";

/** Ganho líquido de **prata** no mês corrente (fuso local): splits menos taxas e estornos; saque (e o desfazer dele) não conta. */
export function monthEarnings(entries: Entry[], now: Date): { total: bigint; splits: number } {
  let total = 0n;
  let splits = 0;
  const reversed = reversedIds(entries);
  for (const e of entries) {
    const at = new Date(e.createdAt);
    if (at.getFullYear() !== now.getFullYear() || at.getMonth() !== now.getMonth()) continue;
    if (e.currency !== SILVER || e.kind === "withdrawal") continue;
    // Estorno de saque (pago no jogo desfeito, TASK-097) devolve prata ao saldo, mas não é ganho: o crédito
    // do split já foi contado.
    if (e.kind === "reversal" && e.referenceType === "withdrawal") continue;
    total += e.amount;
    if (isLiveSplit(e, reversed)) splits += 1;
  }
  return { total, splits };
}

/** Crédito de split de **prata** mais recente, ou null. */
export function lastSplit<T extends Entry>(entries: T[]): T | null {
  let best: T | null = null;
  const reversed = reversedIds(entries);
  for (const e of entries) {
    if (e.currency === SILVER && isLiveSplit(e, reversed) && (!best || e.createdAt > best.createdAt)) best = e;
  }
  return best;
}

/**
 * Título da linha do extrato: a origem do lançamento em PT-BR (AC#1). O `memo` é o que a staff escreveu
 * (motivo do estorno, nota do ajuste) e vira o detalhe abaixo do título.
 */
export const entryTitle = (kind: LedgerEntryKind): string => LEDGER_ENTRY_KIND_LABELS[kind];
