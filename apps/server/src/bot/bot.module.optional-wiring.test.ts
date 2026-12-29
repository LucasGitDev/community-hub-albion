import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type SourceFile, unexportedOptionalTokens, optionalInjectedTokens } from "./optional-wiring.js";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SRC = fileURLToPath(new URL("../", import.meta.url));
const BOT_DIR = "apps/server/src/bot/";
const BOT_MODULE = "apps/server/src/bot/bot.module.ts";

/** Todo `.ts` de produção sob `apps/server/src`, com caminho relativo à raiz. */
function productionSources(dir = SRC): SourceFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return productionSources(full);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts") || entry.name.endsWith(".d.ts")) return [];
    return [{ path: relative(REPO_ROOT, full), source: readFileSync(full, "utf8") }];
  });
}

/**
 * Contrato (TASK-105, origem TASK-243 e TASK-248): token que o BotModule fornece e um serviço de outro módulo injeta
 * com `@Optional()` tem de estar em `exports`. Sem isso o consumidor recebe `null` e a feature some em silêncio.
 */
describe("fiação opcional do BotModule", () => {
  it("todo token @Optional de fora do bot que o BotModule fornece está exportado", () => {
    const files = productionSources();
    const botModule = files.find((f) => f.path === BOT_MODULE);
    expect(botModule, "bot.module.ts precisa existir").toBeDefined();
    // Sanidade: a varredura enxerga consumidores reais (senão o teste passaria vazio).
    const consumers = files.filter((f) => !f.path.startsWith(BOT_DIR)).flatMap((f) => optionalInjectedTokens(f.source));
    expect(consumers).toContain("EVENT_SUMMONER");
    expect(unexportedOptionalTokens(botModule!, files, BOT_DIR)).toEqual([]);
  });

  it("pega o erro: token @Optional de outro módulo, fornecido pelo bot e não exportado, reprova", () => {
    const botModule: SourceFile = {
      path: "apps/server/src/bot/bot.module.ts",
      source: `@Module({ providers: [{ provide: EXEMPLO_TOKEN, useValue: 1 }], exports: [OUTRO_TOKEN] })`,
    };
    const consumer: SourceFile = {
      path: "apps/server/src/exemplo/exemplo.service.ts",
      source: "constructor(@Optional() @Inject(EXEMPLO_TOKEN) private readonly x: unknown | null = null) {}",
    };
    expect(unexportedOptionalTokens(botModule, [consumer], BOT_DIR)).toEqual([
      { token: "EXEMPLO_TOKEN", consumer: "apps/server/src/exemplo/exemplo.service.ts" },
    ]);
  });

  it("o mesmo token exportado passa, e o consumidor dentro de bot/ não conta", () => {
    const botModule: SourceFile = {
      path: "apps/server/src/bot/bot.module.ts",
      source: `@Module({ providers: [{ provide: EXEMPLO_TOKEN, useValue: 1 }], exports: [EXEMPLO_TOKEN] })`,
    };
    const externo: SourceFile = { path: "apps/server/src/exemplo/x.service.ts", source: "@Optional() @Inject(EXEMPLO_TOKEN) x" };
    const interno: SourceFile = { path: "apps/server/src/bot/y.service.ts", source: "@Inject(EXEMPLO_TOKEN) @Optional() y" };
    expect(unexportedOptionalTokens(botModule, [externo, interno], BOT_DIR)).toEqual([]);
    const semExport: SourceFile = { ...botModule, source: botModule.source.replace("exports: [EXEMPLO_TOKEN]", "exports: []") };
    expect(unexportedOptionalTokens(semExport, [externo, interno], BOT_DIR)).toEqual([
      { token: "EXEMPLO_TOKEN", consumer: "apps/server/src/exemplo/x.service.ts" },
    ]);
  });
});
