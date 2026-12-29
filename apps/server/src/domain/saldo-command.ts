import { CURRENCY_LABELS, formatAmount, formatBrasilia, ledgerEntryLabel, type Currency, type LedgerEntryKind, type LedgerReferenceType } from "@albion-hub/shared";
import { escapeDiscordText } from "./welcome-dm.js";

/**
 * Texto e montagem do `/saldo` (TASK-107). Funções puras: sem discord.js e sem banco. O comando lê o mesmo que a
 * carteira do painel lê e entrega o número pronto aqui; nenhuma conta de saldo mora neste arquivo.
 */

export const SALDO_COMMAND = {
  name: "saldo",
  description: "Mostra seu saldo e os últimos lançamentos (só você vê)",
} as const;

/** Quantos lançamentos entram na resposta, somando as duas moedas: a mesma leitura do extrato, limitada a 5. */
export const SALDO_ENTRY_LIMIT = 5;

export const SALDO_REPLIES = {
  wrongGuild: "Esse comando só funciona no servidor da guilda.",
  unregistered: "Você ainda não tem conta no painel. Use /registrar para registrar seu nick e começar.",
  failed: "Não consegui consultar seu saldo agora. Tente de novo em instantes.",
  noEntries: "Sem lançamento ainda.",
} as const;

/** Lançamento como o comando recebe do ledger: valor em bigint (Q20), sem nota interna nem autor. */
export interface SaldoEntryInput {
  amount: bigint;
  currency: Currency;
  kind: LedgerEntryKind;
  referenceType: LedgerReferenceType | null;
  referenceId: string | null;
  createdAt: Date;
}

export interface SaldoInput {
  silver: { available: bigint; reserved: bigint };
  buffunfa: bigint;
  /** Já limitados a `SALDO_ENTRY_LIMIT` e do mais novo para o mais antigo, como o extrato devolve. */
  entries: SaldoEntryInput[];
  /** Link do painel quando PUBLIC_URL existe; sem ele a resposta só não cita o painel. */
  publicUrl: string | null;
}

/** Forma neutra do embed da resposta: o gateway entrega como está ao Discord. */
export interface SaldoEmbed {
  title: string;
  description?: string;
  color: number;
  fields: { name: string; value: string; inline?: boolean }[];
}

const COLOR = 0x3498db;

/** Valor com sinal explícito: `+1.000 prata` para crédito, `-340 Buffunfa` para débito. */
function signedAmount(amount: bigint, currency: Currency): string {
  const text = formatAmount(amount, currency);
  return amount > 0n ? `+${text}` : text;
}

/** Uma linha do extrato: data em Brasília, rótulo da origem e valor com sinal e moeda. */
export function formatSaldoEntry(entry: SaldoEntryInput): string {
  const label = escapeDiscordText(ledgerEntryLabel({ kind: entry.kind, referenceType: entry.referenceType, referenceId: entry.referenceId }));
  return `${formatBrasilia(entry.createdAt)} · ${label} · ${signedAmount(entry.amount, entry.currency)}`;
}

/** Monta a resposta efêmera. Sem lançamento, diz isso numa frase em vez de deixar o campo vazio. */
export function buildSaldoEmbed(input: SaldoInput): SaldoEmbed {
  const lines = input.entries.map(formatSaldoEntry);
  return {
    title: "Seu saldo",
    ...(input.publicUrl ? { description: `Extrato completo no painel: ${input.publicUrl}` } : {}),
    color: COLOR,
    fields: [
      { name: "Prata disponível", value: formatAmount(input.silver.available, "silver"), inline: true },
      { name: "Prata reservada em saque", value: formatAmount(input.silver.reserved, "silver"), inline: true },
      { name: CURRENCY_LABELS.buffunfa, value: formatAmount(input.buffunfa, "buffunfa"), inline: true },
      { name: "Últimos lançamentos", value: lines.length > 0 ? lines.join("\n") : SALDO_REPLIES.noEntries },
    ],
  };
}
