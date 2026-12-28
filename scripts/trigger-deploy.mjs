#!/usr/bin/env node
/**
 * Dispara o deploy no Easypanel (TASK-100, AC6). Usado pelo workflow `deploy` e pelo pipeline local.
 *
 * A URL do webhook é o segredo inteiro (quem a tem dispara deploy). Por isso: vem SÓ de
 * EASYPANEL_DEPLOY_WEBHOOK (env), nunca de argumento de linha de comando, e nunca é impressa.
 * Falha imprime só o status HTTP ou o código do erro de rede (ex.: ENOTFOUND), nunca a mensagem.
 *
 * Saída: 0 aceito (2xx) · 1 falha da chamada · 2 configuração inválida.
 * Redirecionamento (3xx) é falha: seguir por conta própria viraria um GET silencioso e o deploy não
 * dispara. `redirect: "manual"` impede o fetch de seguir sozinho.
 */
import { pathToFileURL } from "node:url";
import { errorCode } from "./verify-deploy.mjs";

export const DEPLOY_TIMEOUT_MS = 30_000;

/** Devolve a URL limpa ou null. Nunca lança e nunca devolve o valor em mensagem. */
export function parseWebhook(raw) {
  const value = (raw ?? "").trim();
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return value;
  } catch {
    // URL inválida: cai no null abaixo, sem eco do valor.
  }
  return null;
}

/** Uma chamada POST. Resultado nunca traz a URL, o corpo da resposta nem a mensagem do erro. */
export async function triggerDeploy(url, { fetchImpl, timeoutMs = DEPLOY_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await (fetchImpl ?? fetch)(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { ok: false, reason: `sem resposta (${errorCode(err)})` };
  }
  await res.arrayBuffer().catch(() => undefined);
  if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
  if (res.status >= 300 && res.status < 400) return { ok: false, reason: `redirecionamento HTTP ${res.status} não seguido (deploy não disparado)` };
  return { ok: false, reason: `HTTP ${res.status}` };
}

/** CLI com dependências injetáveis (testes). Devolve o código de saída. */
export async function runCli({ env = process.env, fetchImpl, timeoutMs, log = console.log, err = console.error } = {}) {
  const url = parseWebhook(env.EASYPANEL_DEPLOY_WEBHOOK);
  if (!url) {
    err("✗ EASYPANEL_DEPLOY_WEBHOOK ausente ou inválida (esperado URL http(s)): nada foi disparado.");
    return 2;
  }
  const result = await triggerDeploy(url, { fetchImpl, timeoutMs });
  if (!result.ok) {
    err(`✗ Webhook do Easypanel falhou: ${result.reason}.`);
    return 1;
  }
  log(`Deploy aceito pelo Easypanel (HTTP ${result.status}).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(
    await runCli().catch(() => {
      console.error("✗ Erro inesperado ao disparar o webhook do Easypanel.");
      return 1;
    }),
  );
}
