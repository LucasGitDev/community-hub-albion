import { formatAmount } from "@albion-hub/shared";
import type { EmbedView } from "./embed-view.js";
import { escapeMarkdown } from "./timeline.js";

/** Saque pendente há mais de 24 h vira aviso à staff (TASK-109, decisão 6). */
export const STALE_WITHDRAWAL_AFTER_MS = 24 * 60 * 60 * 1000;

/** Até 10 linhas no embed; o resto vira "e mais N" (o embed nunca é recusado pelo tamanho). */
export const STALE_WITHDRAWAL_MAX_LINES = 10;

export interface StaleWithdrawalLine {
  nick: string;
  amount: bigint;
  createdAt: Date;
}

/** Há quanto tempo, em horas até 2 dias e em dias depois: "há 26 h", "há 3 dias". */
export function describeAge(ms: number): string {
  const hours = Math.max(0, Math.floor(ms / 3_600_000));
  if (hours < 48) return `há ${hours} h`;
  return `há ${Math.floor(hours / 24)} dias`;
}

/**
 * Embed único para a passada: um saque ou vários parados na mesma passada (o primeiro envio pega os antigos
 * de uma vez). Mais antigo primeiro, com nick, valor e idade. Link para a fila da staff.
 */
export function buildStaleWithdrawalView(lines: readonly StaleWithdrawalLine[], now: Date, panelUrl: string | null): EmbedView {
  const sorted = [...lines].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const shown = sorted.slice(0, STALE_WITHDRAWAL_MAX_LINES);
  const rows = shown.map((l) => `• ${escapeMarkdown(l.nick)} · ${formatAmount(l.amount, "silver")} prata · ${describeAge(now.getTime() - l.createdAt.getTime())}`);
  if (sorted.length > shown.length) rows.push(`… e mais ${sorted.length - shown.length}`);
  const queue = panelUrl ? `${panelUrl.replace(/\/+$/, "")}/staff/saques` : "painel, em Staff > Saques";
  const title = sorted.length === 1 ? "Saque parado há mais de 24 h" : `${sorted.length} saques parados há mais de 24 h`;
  return {
    title,
    description: [...rows, `Fila de saques: ${queue}`].join("\n"),
    color: 0xf1c40f,
    fields: [],
    buttons: [],
  };
}
