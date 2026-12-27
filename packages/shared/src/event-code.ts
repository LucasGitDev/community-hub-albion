/**
 * Código visual do evento (TASK-061): 4 caracteres, letra-número-letra-número, como `#A7K2`. Serve
 * para dizer em voz alta de qual evento se está falando. Guardado sem `#` e em maiúsculas; o `#` é só
 * apresentação.
 */

/** Sem I, L, O (confundem com 1 e 0), nem B, S, Z (confundem com 8, 5 e 2). */
export const EVENT_CODE_LETTERS = "ACDEFGHJKMNPQRTUVWXY";
/** Sem 0 e 1, pelo mesmo motivo. */
export const EVENT_CODE_DIGITS = "23456789";

const L = EVENT_CODE_LETTERS.length;
const D = EVENT_CODE_DIGITS.length;

export const EVENT_CODE_SPACE = L * D * L * D;

/** Mesma expressão do check `events_code_format` no banco. */
export const EVENT_CODE_PATTERN = `^[${EVENT_CODE_LETTERS}][${EVENT_CODE_DIGITS}][${EVENT_CODE_LETTERS}][${EVENT_CODE_DIGITS}]$`;

/**
 * Alternar letra e número já impede palavras; sobram as leituras em "leet" (4 = A, 3 = E). A migration
 * que preencheu os eventos antigos repete esta lista em SQL.
 */
export const EVENT_CODE_DENYLIST: readonly string[] = ["C4C4", "C4G4", "K4C4", "K4G4", "K4K4", "P3N3", "T3T4", "X3C4", "X4N4"];

const FORMAT = new RegExp(EVENT_CODE_PATTERN);

/** Código de número `index` no espaço de `EVENT_CODE_SPACE` combinações (um índice, um código). */
export function eventCodeFromIndex(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= EVENT_CODE_SPACE) throw new RangeError(`Índice de código fora do espaço: ${index}`);
  return (
    EVENT_CODE_LETTERS.charAt(Math.floor(index / (D * L * D))) +
    EVENT_CODE_DIGITS.charAt(Math.floor(index / (L * D)) % D) +
    EVENT_CODE_LETTERS.charAt(Math.floor(index / D) % L) +
    EVENT_CODE_DIGITS.charAt(index % D)
  );
}

/** Lê o que a pessoa digitou (`#a7k2`, ` A7K2 `). `null` quando o texto não tem cara de código. */
export function parseEventCode(input: string): string | null {
  const code = input.trim().replace(/^#/, "").toUpperCase();
  return FORMAT.test(code) ? code : null;
}

export const formatEventCode = (code: string): string => `#${code}`;
