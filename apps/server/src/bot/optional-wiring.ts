/**
 * Regra de fiação do BotModule (TASK-105, origem TASK-243 e TASK-248): BotModule é `global: true`, mas um provider
 * dele só chega a serviço de OUTRO módulo se estiver em `exports`. Quem injeta com `@Optional()` recebe `null` em
 * silêncio quando o token não é exportado, e a feature vira no-op. Esta checagem lê o código-fonte: não sobe o
 * Nest nem o Discord, e o teste que a usa percorre todos os arquivos de `apps/server/src`.
 */

/** Tokens injetados com `@Optional()` e `@Inject(TOKEN)` no mesmo parâmetro, nas duas ordens de decorator. */
export function optionalInjectedTokens(source: string): string[] {
  const pattern = /@Optional\(\)\s*@Inject\(\s*(\w+)\s*\)|@Inject\(\s*(\w+)\s*\)\s*@Optional\(\)/g;
  return [...source.matchAll(pattern)].map((m) => m[1] ?? m[2] ?? "");
}

/** Tokens fornecidos com `provide: TOKEN` no arquivo do módulo. */
export function providedTokens(source: string): string[] {
  return [...source.matchAll(/provide:\s*(\w+)/g)].map((m) => m[1] ?? "");
}

/** Identificadores listados em `exports: [...]` do módulo. */
export function exportedTokens(source: string): string[] {
  const block = /exports:\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? "";
  return block
    .split(",")
    .map((t) => t.replace(/\/\/.*$/gm, "").trim())
    .filter(Boolean);
}

export interface SourceFile {
  /** Caminho relativo à raiz do repositório, só para a mensagem de erro. */
  path: string;
  source: string;
}

export interface WiringProblem {
  token: string;
  consumer: string;
}

/**
 * Tokens que o BotModule fornece, não exporta, e que um consumidor FORA da pasta `bot/` injeta com `@Optional()`.
 * Consumidor dentro de `bot/` fica de fora de propósito: usa o provider pelo próprio módulo.
 */
export function unexportedOptionalTokens(botModule: SourceFile, files: SourceFile[], botDirPrefix: string): WiringProblem[] {
  const provided = new Set(providedTokens(botModule.source));
  const exported = new Set(exportedTokens(botModule.source));
  const problems: WiringProblem[] = [];
  for (const file of files) {
    if (file.path.startsWith(botDirPrefix)) continue;
    for (const token of optionalInjectedTokens(file.source)) {
      if (provided.has(token) && !exported.has(token)) problems.push({ token, consumer: file.path });
    }
  }
  return problems;
}
