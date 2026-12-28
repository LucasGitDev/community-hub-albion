import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { DEPLOY_TIMEOUT_MS, runCli, triggerDeploy } from "./trigger-deploy.mjs";

/** Servidor HTTP falso. `hits` guarda os caminhos chamados, para provar que nada foi seguido sozinho. */
async function fake(handler) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, hits, port: server.address().port, host: `127.0.0.1:${server.address().port}` };
}

const SECRET_PATH = "/api/deploy/TOKEN-SEGREDO-9f8e7d6c5b4a";

/** Captura toda a saída do CLI (stdout e stderr). */
async function cli(env, opts = {}) {
  const out = [];
  const code = await runCli({ env, log: (...m) => out.push(m.join(" ")), err: (...m) => out.push(m.join(" ")), ...opts });
  return { code, text: out.join("\n") };
}

/** Nenhuma das partes sensíveis pode aparecer na saída: host, porta, caminho ou token. */
function expectClean(text, { host, port, path }) {
  if (host) expect(text).not.toContain(host);
  if (port) expect(text).not.toContain(String(port));
  expect(text).not.toContain("TOKEN-SEGREDO");
  expect(text).not.toContain("9f8e7d6c5b4a");
  if (path) expect(text).not.toContain(path);
  expect(text).not.toContain("/api/deploy");
}

describe("trigger-deploy (TASK-100, AC6: webhook sem vazar URL)", () => {
  it("2xx é aceito, sai 0 e informa só o status", async () => {
    const f = await fake((_req, res) => res.end("ok"));
    try {
      const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: `http://${f.host}${SECRET_PATH}` });
      expect(r.code).toBe(0);
      expect(r.text).toContain("HTTP 200");
      expectClean(r.text, { host: f.host, port: f.port, path: SECRET_PATH });
      expect(f.hits).toEqual([SECRET_PATH]);
    } finally {
      f.server.close();
    }
  });

  it("500 sai 1 e imprime só o status, sem o corpo da resposta nem a URL", async () => {
    const f = await fake((_req, res) => {
      res.writeHead(500);
      res.end("falhou com TOKEN-SEGREDO-9f8e7d6c5b4a");
    });
    try {
      const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: `http://${f.host}${SECRET_PATH}` });
      expect(r.code).toBe(1);
      expect(r.text).toContain("HTTP 500");
      expectClean(r.text, { host: f.host, port: f.port, path: SECRET_PATH });
    } finally {
      f.server.close();
    }
  });

  it("302 é falha: não segue o redirect (nenhum GET silencioso) e não imprime o destino", async () => {
    const f = await fake((req, res) => {
      if (req.url === SECRET_PATH) {
        res.writeHead(302, { location: "/segundo-salto-ALVO-SECRETO" });
        return res.end();
      }
      res.writeHead(200);
      res.end("seguiu");
    });
    try {
      const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: `http://${f.host}${SECRET_PATH}` });
      expect(r.code).toBe(1);
      expect(r.text).toContain("redirecionamento HTTP 302");
      expect(f.hits).toEqual([SECRET_PATH]);
      expect(r.text).not.toContain("ALVO-SECRETO");
      expectClean(r.text, { host: f.host, port: f.port, path: SECRET_PATH });
    } finally {
      f.server.close();
    }
  });

  it("host inexistente sai 1 com o código do erro, sem host, caminho nem token", async () => {
    const url = "https://deploy-inexistente-task100.invalid/api/deploy/TOKEN-SEGREDO-9f8e7d6c5b4a";
    const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: url });
    expect(r.code).toBe(1);
    expect(r.text).toContain("sem resposta (");
    expect(r.text).not.toContain("deploy-inexistente-task100");
    expect(r.text).not.toContain(".invalid");
    expectClean(r.text, { path: "/api/deploy/TOKEN-SEGREDO" });
  });

  it("servidor que não responde estoura o prazo com código timeout, sem URL", async () => {
    const f = await fake(() => undefined);
    try {
      const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: `http://${f.host}${SECRET_PATH}` }, { timeoutMs: 100 });
      expect(r.code).toBe(1);
      expect(r.text).toContain("sem resposta (timeout)");
      expectClean(r.text, { host: f.host, port: f.port, path: SECRET_PATH });
    } finally {
      f.server.close();
    }
  });

  it("URL inválida sai 2 com mensagem fixa e não ecoa o valor", async () => {
    for (const bad of ["ftp://segredo-token.example/api/deploy/TOKEN-SEGREDO-9f8e7d6c5b4a", "nao e url TOKEN-SEGREDO-9f8e7d6c5b4a", ""]) {
      const r = await cli({ EASYPANEL_DEPLOY_WEBHOOK: bad });
      expect(r.code).toBe(2);
      expect(r.text).toContain("ausente ou inválida");
      expect(r.text).not.toContain("segredo-token");
      expectClean(r.text, {});
    }
  });

  it("a chamada usa POST, redirect manual e o prazo de 30 s por padrão", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, init });
      return new Response(null, { status: 200 });
    };
    const out = await triggerDeploy("https://painel.exemplo.com/api/deploy/x", { fetchImpl });
    expect(out).toEqual({ ok: true, status: 200 });
    expect(seen[0].init.method).toBe("POST");
    expect(seen[0].init.redirect).toBe("manual");
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(DEPLOY_TIMEOUT_MS).toBe(30_000);
  });
});
