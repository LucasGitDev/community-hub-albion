import { randomBytes } from "node:crypto";
import postgres from "postgres";

type Sql = postgres.Sql;

/**
 * Banco base de cada run: `ahtest_<hex>`. As suites derivam `ahtest_<hex>_<sufixo>` a partir dele.
 * O padrão é estrito de propósito: a varredura só pode tocar banco que este módulo criou. Nome de
 * banco de dev, de outro worktree ou de run antigo sem o formato fica fora.
 */
const RUN_DATABASE = /^(ahtest_[0-9a-f]+)(?:_|$)/;

export interface TestRun {
  /** Banco base do run (`ahtest_<hex>`). */
  database: string;
  /** URL do banco base: é o que as suites recebem em TEST_DATABASE_URL. */
  url: string;
  /** Derruba todos os bancos do run e fecha a prova de vida. */
  close: () => Promise<void>;
}

interface RunDatabase {
  name: string;
  run: string;
}

/**
 * Conexão para o servidor. `idle_timeout` e `max_lifetime` ficam explícitos: o default do postgres.js
 * recicla a conexão entre 30 e 60 min, e nesse intervalo o run ficaria sem prova de vida.
 */
export function openConnection(url: string, applicationName?: string): Sql {
  return postgres(url, {
    max: 1,
    idle_timeout: 0,
    max_lifetime: null,
    connection: applicationName ? { application_name: applicationName } : {},
    onnotice: () => {},
  });
}

export function newRunDatabase(): string {
  return `ahtest_${randomBytes(6).toString("hex")}`;
}

export interface StartTestRunOptions {
  /** Intervalo do heartbeat da sessão de prova (default 1s). */
  heartbeatMs?: number;
}

export interface SweepOptions {
  /** Espera antes de confirmar que um run ausente continua ausente (default 5s). Deve ser maior que o heartbeat. */
  confirmMs?: number;
}

const HEARTBEAT_MS = 1_000;
const CONFIRM_MS = 5_000;

/**
 * Cria o banco base de um run. A conexão de prova de vida (application_name = nome do banco base)
 * abre antes de qualquer criação: outro run que varra o servidor vê o run vivo desde o primeiro instante.
 */
export async function startTestRun(originalUrl: string, options: StartTestRunOptions = {}): Promise<TestRun> {
  const database = newRunDatabase();
  const proof = openConnection(originalUrl, database);
  try {
    await proof`select 1`;
    await sweepStaleRuns(proof);
    await proof.unsafe(`create database "${database}"`);
  } catch (error) {
    await proof.end();
    throw error;
  }
  // Uma sessão ociosa pode cair (queda de TCP, sleep do laptop) e o postgres.js só reconecta na próxima
  // query: o heartbeat faz essa query. Sem ele, a sessão de prova some e outro run varre este.
  const stopHeartbeat = startHeartbeat(proof, options.heartbeatMs ?? HEARTBEAT_MS);
  return {
    database,
    url: withDatabase(originalUrl, database),
    close: () => closeRun(proof, database, stopHeartbeat),
  };
}

/**
 * Heartbeat da prova de vida: `select 1` a cada intervalo, sem sobrepor. Erro é engolido de propósito:
 * o próximo beat reconecta (com o mesmo application_name). Timer `unref`: não segura o processo.
 */
function startHeartbeat(proof: Sql, everyMs: number): () => void {
  let busy = false;
  const beat = async () => {
    if (busy) return;
    busy = true;
    try {
      await proof`select 1`;
    } catch {
      // A próxima batida reconecta; nada a fazer aqui, e não pode virar rejeição não tratada.
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void beat(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Derruba os bancos de runs sem sessão viva. Um run morto (kill -9, crash) não fecha a conexão de
 * prova, então a sessão some do pg_stat_activity e a próxima varredura limpa o que ele deixou.
 * Ausência na primeira checagem não basta: a sessão pode só ter caído, e o heartbeat do run a
 * reabre. Por isso o run ausente é rechecado após `confirmMs` e só é derrubado se continuar ausente.
 * Sem candidatos, não há espera. Dois runs varrendo ao mesmo tempo é normal: `if exists` tolera o
 * banco que o outro já derrubou.
 */
export async function sweepStaleRuns(sql: Sql, options: SweepOptions = {}): Promise<string[]> {
  const databases = await listRunDatabases(sql);
  const suspects = await absentRuns(sql, [...new Set(databases.map((d) => d.run))]);
  if (suspects.length === 0) return [];
  await new Promise((resolve) => setTimeout(resolve, options.confirmMs ?? CONFIRM_MS));
  const dead = new Set(await absentRuns(sql, suspects));
  const stale = databases.filter((d) => dead.has(d.run));
  for (const d of stale) await dropDatabase(sql, d.name);
  return stale.map((d) => d.name);
}

async function absentRuns(sql: Sql, runs: string[]): Promise<string[]> {
  const alive = await aliveApplicationNames(sql, runs);
  return runs.filter((run) => !alive.has(run));
}

async function closeRun(proof: Sql, database: string, stopHeartbeat: () => void): Promise<void> {
  // O heartbeat para antes de derrubar: um beat em voo reconectaria a sessão no meio da limpeza.
  stopHeartbeat();
  try {
    for (const d of await listRunDatabases(proof)) {
      if (d.run === database) await dropDatabase(proof, d.name);
    }
  } finally {
    // Se a derrubada falhar, o banco sobra mas sem sessão: a próxima varredura o recolhe.
    await proof.end();
  }
}

async function listRunDatabases(sql: Sql): Promise<RunDatabase[]> {
  const rows = await sql<{ datname: string }[]>`select datname from pg_database`;
  return rows.flatMap(({ datname }) => {
    const run = datname.match(RUN_DATABASE)?.[1];
    return run ? [{ name: datname, run }] : [];
  });
}

async function aliveApplicationNames(sql: Sql, runs: string[]): Promise<Set<string>> {
  // `::text[]` deixa o array vazio tipado; sem ele o postgres não sabe o tipo de `any`.
  const rows = await sql<{ application_name: string }[]>`
    select application_name from pg_stat_activity where application_name = any(${runs}::text[])`;
  return new Set(rows.map((r) => r.application_name));
}

async function dropDatabase(sql: Sql, name: string): Promise<void> {
  // `name` sai só do padrão estrito (hex e `_`), então não há o que escapar além das aspas.
  // `with (force)` encerra sessões órfãs de suites que morreram junto com o run.
  await sql.unsafe(`drop database if exists "${name}" with (force)`);
}

function withDatabase(url: string, database: string): string {
  const target = new URL(url);
  target.pathname = `/${database}`;
  return target.toString();
}

/**
 * globalSetup do vitest: roda uma vez, na main, antes de os workers subirem (eles copiam process.env
 * nesse momento). Sem banco, não faz nada e as suites pulam como antes.
 */
export default async function setupTestDatabases(): Promise<(() => Promise<void>) | undefined> {
  const originalUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!originalUrl) return undefined;
  const run = await startTestRun(originalUrl);
  process.env.TEST_DATABASE_URL = run.url;
  // Só se já estava definido: assim nenhum código do run cai no banco original pelo fallback.
  if (process.env.DATABASE_URL) process.env.DATABASE_URL = run.url;
  return run.close;
}
