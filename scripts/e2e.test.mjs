import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { openConnection, startTestRun } from "../packages/db/src/test-database.ts";

const LAUNCHER = fileURLToPath(new URL("./e2e.mjs", import.meta.url));
const HOLD = fileURLToPath(new URL("./fixtures/e2e-hold.mjs", import.meta.url));
const dbUrl = process.env.TEST_DATABASE_URL;

/** Lançador real, com o Playwright trocado pelo fixture que só segura o banco até receber sinal. */
function launch(dir, name) {
  const env = { ...process.env, E2E_PLAYWRIGHT_CMD: `${process.execPath} ${HOLD}`, E2E_HOLD_FILE: join(dir, `${name}.json`) };
  delete env.E2E_REUSE_SERVER;
  return spawn(process.execPath, [LAUNCHER], { env, stdio: "ignore" });
}

async function waitHold(dir, name) {
  const file = join(dir, `${name}.json`);
  await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 60_000, interval: 100 });
  return JSON.parse(readFileSync(file, "utf8"));
}

function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", resolve));
}

async function databaseExists(name) {
  const sql = openConnection(dbUrl);
  try {
    const rows = await sql`select 1 from pg_database where datname = ${name}`;
    return rows.length === 1;
  } finally {
    await sql.end();
  }
}

describe.skipIf(!dbUrl)("lançador do e2e: banco próprio por rodada (TASK-105)", () => {
  it("dois lançadores ao mesmo tempo têm bancos próprios, e Ctrl+C apaga só o banco de quem recebeu o sinal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-launcher-"));
    try {
      const a = launch(dir, "a");
      const b = launch(dir, "b");
      const holdA = await waitHold(dir, "a");
      const holdB = await waitHold(dir, "b");
      expect(holdA.database).not.toBe(holdB.database);
      expect(await databaseExists(holdA.database)).toBe(true);
      expect(await databaseExists(holdB.database)).toBe(true);

      a.kill("SIGINT");
      await exited(a);
      expect(await databaseExists(holdA.database)).toBe(false);
      expect(await databaseExists(holdB.database)).toBe(true);

      b.kill("SIGINT");
      await exited(b);
      expect(await databaseExists(holdB.database)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("lançador morto com kill -9 deixa o banco, e a varredura da rodada seguinte o apaga", async () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-launcher-"));
    try {
      const c = launch(dir, "c");
      const hold = await waitHold(dir, "c");
      expect(await databaseExists(hold.database)).toBe(true);

      c.kill("SIGKILL");
      await exited(c);
      process.kill(hold.pid, "SIGKILL");
      // O banco sobrevive ao lançador morto: sem sessão de prova, a varredura o recolhe.
      expect(await databaseExists(hold.database)).toBe(true);

      const next = await startTestRun(dbUrl);
      try {
        expect(await databaseExists(hold.database)).toBe(false);
      } finally {
        await next.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
