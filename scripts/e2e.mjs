#!/usr/bin/env node
/**
 * Lançador do e2e (TASK-105). Cria um banco próprio para a rodada, roda `playwright test` apontado para ele e
 * apaga o banco no fim. Assim o banco da pessoa (ou o de outro gate em andamento) nunca acumula dado de rodada
 * anterior, e dois gates podem rodar ao mesmo tempo.
 *
 *   node scripts/e2e.mjs [args do playwright]     usado por `pnpm e2e` e pelo gate (`quality-gate.mjs run e2e`)
 *
 * Por que aqui e não no globalSetup: o webServer do Playwright sobe ANTES do globalSetup, e ele já precisa do
 * banco (as migrations rodam no boot dele). Por isso o banco é criado antes do Playwright existir.
 *
 * Ctrl+C: o sinal vai ao Playwright, que encerra o webServer; o lançador espera o filho sair e só então apaga o
 * banco. `kill -9` no lançador não apaga nada: a próxima rodada varre o banco órfão (test-database.ts).
 *
 * Variáveis: E2E_REUSE_SERVER=true usa o banco que a pessoa apontou, sem banco próprio (ela subiu o servidor).
 * E2E_PLAYWRIGHT_CMD troca o comando do Playwright; existe para os testes do próprio lançador.
 */
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { startTestRun } from "../packages/db/src/test-database.ts";

const DEFAULT_COMMAND = "pnpm exec playwright test";

/** Roda o comando do Playwright apontado para `url` (ou sem banco próprio) e devolve o código de saída. */
export async function runE2e({ args, env = process.env, command = env.E2E_PLAYWRIGHT_CMD || DEFAULT_COMMAND, reuseServer = env.E2E_REUSE_SERVER === "true" } = {}) {
  const originalUrl = env.TEST_DATABASE_URL || env.DATABASE_URL;
  if (!originalUrl || reuseServer) {
    return spawnAndWait(command, args, env);
  }
  const run = await startTestRun(originalUrl);
  console.log(`e2e: banco desta rodada ${run.database} (apagado no fim)`);
  const childEnv = { ...env, TEST_DATABASE_URL: run.url };
  // Mesma regra do globalSetup do vitest: só troca o DATABASE_URL se ele já estava definido.
  if (env.DATABASE_URL) childEnv.DATABASE_URL = run.url;
  try {
    return await spawnAndWait(command, args, childEnv);
  } finally {
    await run.close();
    console.log(`e2e: banco ${run.database} apagado`);
  }
}

/** Espera o filho sair. Sinal recebido vai ao filho; o lançador só termina depois que ele sair. */
function spawnAndWait(command, args, env) {
  const [bin, ...pre] = command.split(/\s+/).filter(Boolean);
  return new Promise((resolve) => {
    const child = spawn(bin, [...pre, ...args], { stdio: "inherit", env });
    const forward = (signal) => child.kill(signal);
    const onInt = () => forward("SIGINT");
    const onTerm = () => forward("SIGTERM");
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    child.on("exit", (code, signal) => {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      resolve(code ?? (signal ? 1 : 0));
    });
    child.on("error", (error) => {
      console.error(`e2e: não consegui iniciar "${command}": ${error.message}`);
      resolve(1);
    });
  });
}

const isMain = import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    process.exitCode = await runE2e({ args: process.argv.slice(2) });
  } catch (error) {
    console.error(`e2e: não consegui criar o banco da rodada: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
