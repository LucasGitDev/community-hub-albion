import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BOT_DIR = fileURLToPath(new URL(".", import.meta.url));

/** Todo .ts de produção dentro de bot/ (os testes ficam de fora: eles podem montar o que quiserem). */
function productionFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return productionFiles(path);
    return entry.endsWith(".ts") && !entry.endsWith(".test.ts") ? [path] : [];
  });
}

/**
 * Trava da TASK-112: a permissão de quem age pelo bot sai só de `loadBotActor` (auth/bot-actor.ts), que
 * confere o banimento antes. Chamar `defineAbilityFor` direto num arquivo do bot reabre o furo em que um
 * banido com papéis ainda ativos age. Se este teste falhar, troque a chamada por `loadBotActor`.
 */
describe("bot não monta permissão por fora (TASK-112, AC#3)", () => {
  it("nenhum arquivo de produção em apps/server/src/bot chama defineAbilityFor", () => {
    const offenders = productionFiles(BOT_DIR)
      .filter((file) => /\bdefineAbilityFor\s*\(/.test(readFileSync(file, "utf8")))
      .map((file) => relative(BOT_DIR, file));
    expect(offenders).toEqual([]);
  });
});
