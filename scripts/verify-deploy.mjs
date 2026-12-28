#!/usr/bin/env node
/**
 * Confirma que a produção está com o commit publicado (TASK-100). Usado pelo workflow `deploy` do
 * GitHub Actions (passo final, depois do webhook) e pelo pipeline local (`scripts/local-pipeline.mjs`).
 *
 * Consulta `GET <HUB_URL>/api/version` até o commit no ar bater com o esperado:
 *   - igual ao esperado                                  → confirmado
 *   - no ar há commit MAIS NOVO que contém o esperado     → substituído (sucesso, com aviso)
 *   - prazo esgotado                                     → falha, dizendo o esperado e o que está no ar
 * Produção antiga (sem /api/version: 404 ou HTML da SPA) conta como "ainda não subiu", não como erro.
 *
 * Entrada:
 *   HUB_URL        env, obrigatória: origem pública (http(s)://host). Só por env: nunca vai em argumento.
 *   DEPLOY_SHA     env ou --commit <sha>: commit esperado (SHA completo).
 *   VERIFY_TIMEOUT_S / --timeout <s>    prazo, padrão 600 (10 min).
 *   VERIFY_INTERVAL_S / --interval <s>  intervalo entre consultas, padrão 15.
 *
 * Saída: 0 confirmado ou substituído · 1 prazo esgotado · 2 uso ou configuração inválida.
 * Segredo: a URL base e a do webhook nunca são impressas; erros de rede saem só com o código.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SHA = /^[0-9a-f]{7,40}$/i;
const DEFAULT_TIMEOUT_S = 600;
const DEFAULT_INTERVAL_S = 15;
const PROBE_TIMEOUT_MS = 10_000;

const short = (sha) => sha.slice(0, 7);

/**
 * Decisão pura. `relation` diz como o commit no ar se relaciona com o esperado:
 *   "newer"   o no ar contém o esperado (esperado é ancestral dele)
 *   "other"   o no ar é mais antigo ou de outra linha
 *   "unknown" um dos commits não existe no git local, mesmo depois do fetch
 */
export function decideDeploy({ expected, running, relation }) {
  if (!running) return { outcome: "waiting", reason: "produção não respondeu com commit em /api/version" };
  if (running === expected) return { outcome: "confirmed" };
  if (relation === "newer") return { outcome: "superseded", by: running };
  if (relation === "other") return { outcome: "waiting", reason: `no ar está ${short(running)}, ainda não o esperado` };
  return { outcome: "waiting", reason: `commit no ar (${short(running)}) desconhecido no git local: não confirmado` };
}

/**
 * Só o código do erro, nunca a mensagem: a mensagem de falha de rede traz host e porta (ex.: "connect
 * ECONNREFUSED 127.0.0.1:3000"). Sobe a cadeia de `cause`, pega `code` ou o token E... da mensagem.
 */
export function errorCode(err) {
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "timeout";
  for (let e = err; e; e = e.cause) {
    if (typeof e.code === "string" && /^[A-Z_]{3,}$/.test(e.code)) return e.code;
    const token = /\b(E[A-Z]{3,})\b/.exec(String(e.message ?? ""));
    if (token) return token[1];
  }
  return String(err?.name ?? "erro").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "erro";
}

/** Uma consulta a /api/version. Qualquer coisa que não seja JSON com commit válido é "ainda não subiu". */
export async function fetchRunningCommit(baseUrl, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/version`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { ok: false, reason: `sem resposta (${errorCode(err)})` };
  }
  if (res.status !== 200) {
    await res.arrayBuffer().catch(() => undefined);
    return { ok: false, reason: res.status === 404 ? "produção sem /api/version (versão antiga)" : `HTTP ${res.status}` };
  }
  let body;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: "produção sem /api/version (resposta não é JSON: versão antiga)" };
  }
  const commit = typeof body?.commit === "string" ? body.commit.trim().toLowerCase() : "";
  if (!commit) return { ok: false, reason: "/api/version sem commit (versão antiga ou build sem pipeline)" };
  if (!SHA.test(commit)) return { ok: false, reason: "/api/version devolveu commit em formato inválido" };
  return { ok: true, commit };
}

/**
 * Adaptador de git (borda impura). `relation(expected, running)` devolve "newer" | "other" | "unknown".
 * Se algum commit não existe localmente, faz `git fetch` UMA vez na vida do processo e confere de novo.
 */
export function gitRelation(cwd = process.cwd()) {
  const git = (args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  const has = (sha) => git(["cat-file", "-e", `${sha}^{commit}`]).status === 0;
  let fetched = false;
  return async function relation(expected, running) {
    if (!has(expected) || !has(running)) {
      if (!fetched) {
        fetched = true;
        git(["fetch", "--quiet", "origin"]);
      }
      if (!has(expected) || !has(running)) return "unknown";
    }
    const r = git(["merge-base", "--is-ancestor", expected, running]);
    if (r.status === 0) return "newer";
    if (r.status === 1) return "other";
    return "unknown";
  };
}

/**
 * Espera até o commit no ar bater. Sem relógio nem sleep reais no teste: `now` e `sleep` entram por
 * parâmetro. O resultado nunca carrega a URL base.
 */
export async function verifyDeploy({
  baseUrl,
  expected,
  timeoutMs,
  intervalMs,
  fetchRunning = (url) => fetchRunningCommit(url),
  relation,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => undefined,
}) {
  const started = now();
  let last;
  for (;;) {
    const probe = await fetchRunning(baseUrl);
    let running = null;
    if (probe.ok) {
      running = probe.commit;
      const decision = decideDeploy({ expected, running, relation: running === expected ? undefined : await relation(expected, running) });
      if (decision.outcome === "confirmed") return { ok: true, outcome: "confirmed", expected, running };
      if (decision.outcome === "superseded") return { ok: true, outcome: "superseded", expected, running };
      last = decision.reason;
    } else {
      last = probe.reason;
    }
    const elapsed = now() - started;
    if (elapsed >= timeoutMs) return { ok: false, outcome: "timeout", expected, running, reason: last };
    log(`aguardando ${short(expected)}: ${last} (${Math.round(elapsed / 1000)}s)`);
    await sleep(Math.min(intervalMs, timeoutMs - elapsed));
  }
}

/** Lê argumentos e env. Argumentos sobrepõem env. Devolve erro de uso sem ecoar valores. */
export function parseConfig(argv, env) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rawUrl = (env.HUB_URL ?? "").trim().replace(/\/+$/, "");
  let url = null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") url = rawUrl;
  } catch {
    url = null;
  }
  const expected = (arg("--commit") ?? env.DEPLOY_SHA ?? "").trim().toLowerCase();
  const timeoutS = Number(arg("--timeout") ?? env.VERIFY_TIMEOUT_S ?? DEFAULT_TIMEOUT_S);
  const intervalS = Number(arg("--interval") ?? env.VERIFY_INTERVAL_S ?? DEFAULT_INTERVAL_S);
  const errors = [];
  if (!url) errors.push("HUB_URL ausente ou inválida (esperado http(s)://host, configurada como secret/env)");
  if (!SHA.test(expected)) errors.push("commit esperado ausente ou inválido (DEPLOY_SHA ou --commit)");
  if (!(timeoutS > 0) || !(intervalS > 0)) errors.push("prazo e intervalo devem ser números positivos");
  return { errors, baseUrl: url, expected, timeoutMs: timeoutS * 1000, intervalMs: intervalS * 1000 };
}

/** CLI completa com dependências injetáveis (testes). Devolve o código de saída. */
export async function runCli({ argv = process.argv.slice(2), env = process.env, cwd, fetchImpl, log = console.log, err = console.error } = {}) {
  const config = parseConfig(argv, env);
  if (config.errors.length) {
    for (const e of config.errors) err(`✗ ${e}`);
    return 2;
  }
  const relation = gitRelation(cwd);
  const result = await verifyDeploy({
    baseUrl: config.baseUrl,
    expected: config.expected,
    timeoutMs: config.timeoutMs,
    intervalMs: config.intervalMs,
    fetchRunning: (url) => fetchRunningCommit(url, { fetchImpl }),
    relation,
    log,
  });
  if (result.outcome === "confirmed") {
    log(`✓ Versão confirmada no ar: ${short(result.expected)}.`);
    return 0;
  }
  if (result.outcome === "superseded") {
    log(`⚠ Deploy de ${short(result.expected)} substituído por ${short(result.running)}: o commit no ar contém o esperado (publicação mais nova).`);
    return 0;
  }
  const prazo = config.timeoutMs < 60_000 ? `${Math.round(config.timeoutMs / 1000)} s` : `${Math.round(config.timeoutMs / 60_000)} min`;
  const atAir = result.running ? short(result.running) : "nenhuma resposta válida de /api/version";
  err(`✗ Prazo de ${prazo} esgotado sem confirmar o commit ${short(result.expected)}. No ar: ${atAir}. Último motivo: ${result.reason}.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runCli());
}
