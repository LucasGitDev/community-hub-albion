import { randomBytes } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import setupTestDatabases, { newRunDatabase, openConnection, startTestRun, sweepStaleRuns } from "./test-database.js";

const adminUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/**
 * DROP DATABASE força um checkpoint. Com as suites inteiras derrubando bancos em paralelo (e outros
 * worktrees no mesmo servidor), uma derrubada passa de 20s: mesmo limite que as suites usam nos hooks.
 */
const DB_TIMEOUT = 60_000;
/** Confirmação curta nos testes: o default de 5s é de produção e deixaria a suíte lenta. */
const FAST = { confirmMs: 1000 };

/** Restaura variáveis de ambiente mexidas pelo teste (o worker é o processo do próprio teste). */
const withEnv = async (vars: Record<string, string | undefined>, body: () => Promise<void>) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await body();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

describe.skipIf(!adminUrl)("banco por run e varredura de órfãos (Postgres real)", () => {
  let admin: postgres.Sql;

  beforeAll(() => {
    admin = openConnection(adminUrl!);
  });

  afterAll(async () => {
    await admin.end();
  });

  /** Nomes de banco que começam com o prefixo dado (o prefixo é único por teste). */
  const databasesStartingWith = async (prefix: string): Promise<string[]> =>
    (await admin<{ datname: string }[]>`select datname from pg_database where starts_with(datname, ${prefix}) order by 1`).map(
      (r) => r.datname,
    );

  it("limpeza normal: fechar o run derruba o banco base e os filhos", async () => {
    const run = await startTestRun(adminUrl!);
    await admin.unsafe(`create database "${run.database}_loot_split"`);
    expect(await databasesStartingWith(run.database)).toEqual([run.database, `${run.database}_loot_split`]);

    await run.close();

    expect(await databasesStartingWith(run.database)).toEqual([]);
  }, DB_TIMEOUT);

  it("run morto é varrido, e duas varreduras simultâneas não falham", async () => {
    const dead = newRunDatabase();
    await admin.unsafe(`create database "${dead}"`);
    await admin.unsafe(`create database "${dead}_loot_split"`);
    const other = openConnection(adminUrl!);
    try {
      await Promise.all([sweepStaleRuns(admin, FAST), sweepStaleRuns(other, FAST)]);
    } finally {
      await other.end();
    }

    expect(await databasesStartingWith(dead)).toEqual([]);
  }, DB_TIMEOUT);

  it("run vivo em paralelo não é varrido", async () => {
    const live = await startTestRun(adminUrl!);
    try {
      await admin.unsafe(`create database "${live.database}_loot_split"`);

      const dropped = await sweepStaleRuns(admin, FAST);

      expect(dropped).not.toContain(live.database);
      expect(dropped).not.toContain(`${live.database}_loot_split`);
      expect(await databasesStartingWith(live.database)).toEqual([live.database, `${live.database}_loot_split`]);
    } finally {
      await live.close();
    }
  }, DB_TIMEOUT);

  /** Espera a sessão do pid sair do servidor (pg_terminate_backend é assíncrono). */
  const waitForBackendGone = async (pid: number) => {
    for (let i = 0; i < 100; i++) {
      const [{ alive }] = await admin<{ alive: number }[]>`select count(*)::int as alive from pg_stat_activity where pid = ${pid}`;
      if (alive === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`backend ${pid} não saiu`);
  };

  /** Mata a sessão de prova do run por fora, como uma queda de TCP ou um sleep do laptop faria. */
  const dropProofSession = async (database: string) => {
    const [{ pid }] = await admin<{ pid: number }[]>`select pid from pg_stat_activity where application_name = ${database}`;
    await admin`select pg_terminate_backend(${pid})`;
    await waitForBackendGone(pid);
  };

  it("run vivo cuja sessão de prova caiu sobrevive à varredura", async () => {
    const live = await startTestRun(adminUrl!, { heartbeatMs: 100 });
    try {
      await admin.unsafe(`create database "${live.database}_loot_split"`);
      await dropProofSession(live.database);

      const dropped = await sweepStaleRuns(admin, { confirmMs: 1000 });

      expect(dropped).not.toContain(live.database);
      expect(await databasesStartingWith(live.database)).toEqual([live.database, `${live.database}_loot_split`]);
    } finally {
      await live.close();
    }
  }, DB_TIMEOUT);

  it("run morto, com sessão de prova derrubada e sem heartbeat, é varrido após a confirmação", async () => {
    const dead = await startTestRun(adminUrl!, { heartbeatMs: 60_000 });
    await admin.unsafe(`create database "${dead.database}_loot_split"`);
    await dropProofSession(dead.database);

    const started = Date.now();
    const dropped = await sweepStaleRuns(admin, { confirmMs: 1000 });

    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(dropped).toEqual(expect.arrayContaining([dead.database, `${dead.database}_loot_split`]));
    expect(await databasesStartingWith(dead.database)).toEqual([]);
    await dead.close();
  }, DB_TIMEOUT);

  it("banco fora do padrão nunca é derrubado, mesmo quando parece de run", async () => {
    const hex = randomBytes(4).toString("hex");
    const outside = [`ahtest_${hex}x`, `ahtest_nothex_${hex}`, `dev_probe_${hex}`];
    for (const name of outside) await admin.unsafe(`create database "${name}"`);
    try {
      const dropped = await sweepStaleRuns(admin, FAST);

      for (const name of outside) {
        expect(dropped).not.toContain(name);
        expect(await databasesStartingWith(name)).toEqual([name]);
      }
    } finally {
      for (const name of outside) await admin.unsafe(`drop database if exists "${name}"`);
    }
  }, DB_TIMEOUT);

  it("sem URL de banco, o globalSetup não faz nada", async () => {
    await withEnv({ TEST_DATABASE_URL: undefined, DATABASE_URL: undefined }, async () => {
      expect(await setupTestDatabases()).toBeUndefined();
      expect(process.env.TEST_DATABASE_URL).toBeUndefined();
    });
  }, DB_TIMEOUT);

  it("globalSetup troca TEST_DATABASE_URL pelo banco do run e o teardown derruba tudo", async () => {
    await withEnv({ TEST_DATABASE_URL: adminUrl, DATABASE_URL: undefined }, async () => {
      const teardown = await setupTestDatabases();
      const runUrl = process.env.TEST_DATABASE_URL!;
      const database = new URL(runUrl).pathname.slice(1);

      expect(runUrl).not.toBe(adminUrl);
      expect(database).toMatch(/^ahtest_[0-9a-f]{12}$/);
      expect(await databasesStartingWith(database)).toEqual([database]);

      await teardown!();

      expect(await databasesStartingWith(database)).toEqual([]);
    });
  }, DB_TIMEOUT);

  it("globalSetup também atualiza DATABASE_URL quando ela já estava definida", async () => {
    await withEnv({ TEST_DATABASE_URL: undefined, DATABASE_URL: adminUrl }, async () => {
      const teardown = await setupTestDatabases();
      try {
        expect(process.env.DATABASE_URL).toBe(process.env.TEST_DATABASE_URL);
        expect(process.env.DATABASE_URL).not.toBe(adminUrl);
      } finally {
        await teardown!();
      }
    });
  }, DB_TIMEOUT);
});
