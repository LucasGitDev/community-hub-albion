import { CURRENCY_LABELS, describeLedgerAuthor, LEDGER_ENTRY_KIND_LABELS, GUILD_LEDGER_TIME_ZONE, type GuildLedgerEntryDto } from "@albion-hub/shared";

/**
 * CSV do extrato geral da guilda (TASK-099). Feito para abrir direto no Excel pt-BR: separador `;`,
 * UTF-8 com BOM (acentos), quebra CRLF, cabeçalho em português, valor inteiro sem separador de milhar e
 * data no horário de Brasília. Vem das mesmas linhas (`GuildLedgerEntryDto`) que a API JSON devolve.
 */

export const CSV_BOM = "\uFEFF";
export const CSV_SEPARATOR = ";";
export const CSV_NEWLINE = "\r\n";

export const GUILD_LEDGER_CSV_HEADER = ["Data", "Pessoa", "Tipo", "Moeda", "Valor", "Evento", "Descrição", "Autor", "Id", "Estorno de", "Estornado por"] as const;

/**
 * Texto livre (nome, evento, descrição, autor). Duas coisas, nesta ordem:
 * 1. Fórmula: se, depois de ignorar espaços e caracteres de controle ou de formato do início (após NFKC), o texto começar com `=`,
 *    `+`, `-` ou `@`, ou se o primeiro caractere for tab, CR ou LF, prefixa `'`. Planilha trata isso como
 *    fórmula e a executa (`=HYPERLINK(...)`).
 * 2. Campo: aspas em volta quando há `;`, aspas ou quebra de linha, com as aspas internas dobradas.
 *
 * Só para texto livre: valor numérico negativo é número e não passa por aqui.
 */
export function csvText(value: string | null | undefined): string {
  let text = value ?? "";
  // A checagem olha o texto normalizado (largura total vira ASCII) sem caracteres invisíveis do início; o valor gravado segue o original.
  const body = text.normalize("NFKC").replace(/^[\s\p{Cc}\p{Cf}]+/u, "");
  if (/^[\t\r\n]/.test(text) || /^[=+\-@]/.test(body)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: GUILD_LEDGER_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Partes de uma data no horário de Brasília, pelo fuso e não pelo do servidor. */
function brasiliaParts(date: Date): Record<string, string> {
  return Object.fromEntries(dateTime.formatToParts(date).map(({ type, value }) => [type, value]));
}

/** `dd/mm/aaaa hh:mm:ss` em Brasília (o Excel pt-BR reconhece como data). */
export function csvDateTime(date: Date): string {
  const p = brasiliaParts(date);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

/** Uma linha do CSV, já com a quebra no fim. */
export function guildLedgerCsvLine(entry: GuildLedgerEntryDto): string {
  return (
    [
      csvDateTime(new Date(entry.createdAt)),
      csvText(entry.person.name),
      LEDGER_ENTRY_KIND_LABELS[entry.kind],
      CURRENCY_LABELS[entry.currency],
      entry.amount,
      csvText(entry.event?.name ?? null),
      csvText(entry.memo),
      csvText(describeLedgerAuthor(entry)),
      entry.id,
      entry.reversalOf ?? "",
      entry.reversedBy ?? "",
    ].join(CSV_SEPARATOR) + CSV_NEWLINE
  );
}

export const guildLedgerCsvHeaderLine = (): string => GUILD_LEDGER_CSV_HEADER.join(CSV_SEPARATOR) + CSV_NEWLINE;

/** Início do arquivo: BOM e cabeçalho. */
export const guildLedgerCsvPreamble = (): string => CSV_BOM + guildLedgerCsvHeaderLine();

const dayOnly = new Intl.DateTimeFormat("en-CA", { timeZone: GUILD_LEDGER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * Nome do arquivo com o período: `extrato-guilda_2026-11-01_a_2026-11-30.csv`. Sem `from`, começa em
 * "inicio"; sem `to`, termina hoje em Brasília. Só entram datas validadas: nada do texto do usuário.
 */
export function guildLedgerCsvFilename(period: { from?: string; to?: string }, now: Date = new Date()): string {
  return `extrato-guilda_${period.from ?? "inicio"}_a_${period.to ?? dayOnly.format(now)}.csv`;
}
