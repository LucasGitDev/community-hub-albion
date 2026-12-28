import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideDeploy, fetchRunningCommit, gitRelation, parseConfig, runCli, verifyDeploy } from "./verify-deploy.mjs";

const EXPECTED = "a".repeat(40);
const NEWER = "b".repeat(40);
const OTHER = "c".repeat(40);

/** Servidor HTTP falso. `script(n)` devolve a resposta da n-ésima consulta a /api/version. */
function fakeProduction(script) {
  let calls = 0;
  const server = createServer((req, res) => {
    if (req.url !== "/api/version") {
      res.writeHead(404, { "content-type": "text/html" });
      return res.end("<html>spa</html>");
    }
    const reply = script(++calls);
    res.writeHead(reply.status, { "content-type": reply.type ?? "application/json" });
    res.end(reply.body ?? "");
  });
  return {
    server,
    get calls() {
      return calls;
    },
  };
}

const json = (commit) => ({ status: 200, body: JSON.stringify({ version: "0.1.0", commit, builtAt: null }) });

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

const closedPortUrl = async () => {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
};

describe("decideDeploy (TASK-100, regras do deploy)", () => {
  it.each([
    ["sem commit no ar", { expected: EXPECTED, running: null, relation: undefined }, "waiting"],
    ["commit igual ao esperado", { expected: EXPECTED, running: EXPECTED, relation: undefined }, "confirmed"],
    ["no ar há commit mais novo que contém o esperado", { expected: EXPECTED, running: NEWER, relation: "newer" }, "superseded"],
    ["no ar há commit mais antigo ou de outra linha", { expected: EXPECTED, running: OTHER, relation: "other" }, "waiting"],
    ["commit no ar desconhecido no git local", { expected: EXPECTED, running: OTHER, relation: "unknown" }, "waiting"],
  ])("%s -> %s", (_name, input, outcome) => {
    expect(decideDeploy(input).outcome).toBe(outcome);
  });

  it("superseded informa o commit que substituiu", () => {
    expect(decideDeploy({ expected: EXPECTED, running: NEWER, relation: "newer" })).toEqual({ outcome: "superseded", by: NEWER });
  });
});

describe("fetchRunningCommit (TASK-100, consulta a /api/version)", () => {
  let fake;
  let base;
  beforeAll(async () => {
    fake = fakeProduction((n) => (n === 1 ? json(EXPECTED) : n === 2 ? { status: 404, body: "nope" } : n === 3 ? { status: 200, type: "text/html", body: "<html>spa</html>" } : { status: 503, body: "" }));
    base = await listen(fake.server);
  });
  afterAll(() => fake.server.close());

  it("commit válido vira ok", async () => {
    expect(await fetchRunningCommit(base)).toEqual({ ok: true, commit: EXPECTED });
  });

  it("404 é produção antiga, não erro", async () => {
    expect(await fetchRunningCommit(base)).toEqual({ ok: false, reason: "produção sem /api/version (versão antiga)" });
  });

  it("HTML da SPA com 200 também é produção antiga", async () => {
    expect((await fetchRunningCommit(base)).reason).toContain("versão antiga");
  });

  it("outro status vira HTTP x", async () => {
    expect(await fetchRunningCommit(base)).toEqual({ ok: false, reason: "HTTP 503" });
  });

  it("commit ausente ou em formato inválido não confirma", async () => {
    const s = fakeProduction((n) => (n === 1 ? { status: 200, body: JSON.stringify({ version: "0.1.0", commit: null, builtAt: null }) } : json("não-é-sha")));
    const b = await listen(s.server);
    try {
      expect((await fetchRunningCommit(b)).ok).toBe(false);
      expect((await fetchRunningCommit(b)).reason).toContain("formato inválido");
    } finally {
      s.server.close();
    }
  });
});

describe("verifyDeploy (TASK-100, espera o commit publicado)", () => {
  it("confirma quando a produção passa a responder o commit esperado depois de respostas antigas", async () => {
    const fake = fakeProduction((n) => (n < 3 ? { status: 404, body: "" } : json(EXPECTED)));
    const base = await listen(fake.server);
    try {
      const result = await verifyDeploy({ baseUrl: base, expected: EXPECTED, timeoutMs: 5000, intervalMs: 5, relation: async () => "unknown" });
      expect(result).toEqual({ ok: true, outcome: "confirmed", expected: EXPECTED, running: EXPECTED });
      expect(fake.calls).toBe(3);
    } finally {
      fake.server.close();
    }
  });

  it("commit mais novo que contém o esperado conta como substituído, com sucesso", async () => {
    const fake = fakeProduction(() => json(NEWER));
    const base = await listen(fake.server);
    try {
      const result = await verifyDeploy({ baseUrl: base, expected: EXPECTED, timeoutMs: 5000, intervalMs: 5, relation: async () => "newer" });
      expect(result).toMatchObject({ ok: true, outcome: "superseded", running: NEWER });
    } finally {
      fake.server.close();
    }
  });

  it("prazo esgotado falha dizendo o esperado e o commit que está no ar", async () => {
    const fake = fakeProduction(() => json(OTHER));
    const base = await listen(fake.server);
    try {
      const result = await verifyDeploy({ baseUrl: base, expected: EXPECTED, timeoutMs: 60, intervalMs: 5, relation: async () => "other" });
      expect(result).toMatchObject({ ok: false, outcome: "timeout", expected: EXPECTED, running: OTHER });
    } finally {
      fake.server.close();
    }
  });

  it("prazo esgotado sem resposta diz que a produção não respondeu", async () => {
    const base = await closedPortUrl();
    const result = await verifyDeploy({ baseUrl: base, expected: EXPECTED, timeoutMs: 40, intervalMs: 5, relation: async () => "other" });
    expect(result).toMatchObject({ ok: false, running: null });
    expect(result.reason).toContain("sem resposta");
  });

  it("commit desconhecido no git local continua esperando, sem confirmar", async () => {
    const fake = fakeProduction(() => json(OTHER));
    const base = await listen(fake.server);
    let relationCalls = 0;
    try {
      const result = await verifyDeploy({
        baseUrl: base,
        expected: EXPECTED,
        timeoutMs: 60,
        intervalMs: 5,
        relation: async () => {
          relationCalls += 1;
          return "unknown";
        },
      });
      expect(result.outcome).toBe("timeout");
      expect(relationCalls).toBeGreaterThan(1);
    } finally {
      fake.server.close();
    }
  });
});

describe("gitRelation (TASK-100, git real em repositório temporário)", () => {
  const dir = mkdtempSync(join(tmpdir(), "verify-deploy-git-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
  let older;
  let newer;
  beforeAll(() => {
    git("init", "-q");
    writeFileSync(join(dir, "a.txt"), "1");
    git("add", ".");
    git("commit", "-q", "-m", "um");
    older = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "2");
    git("commit", "-q", "-am", "dois");
    newer = git("rev-parse", "HEAD");
  });

  it("commit posterior contém o esperado: newer; anterior: other; inexistente: unknown", async () => {
    const relation = gitRelation(dir);
    expect(await relation(older, newer)).toBe("newer");
    expect(await relation(newer, older)).toBe("other");
    expect(await relation(older, "f".repeat(40))).toBe("unknown");
  });
});

describe("parseConfig (TASK-100, entrada por env e argumentos)", () => {
  it("usa 10 min e 15 s por padrão e aceita o commit do env", () => {
    const config = parseConfig([], { HUB_URL: "https://painel.exemplo.com/", DEPLOY_SHA: EXPECTED });
    expect(config).toEqual({ errors: [], baseUrl: "https://painel.exemplo.com", expected: EXPECTED, timeoutMs: 600_000, intervalMs: 15_000 });
  });

  it("argumentos sobrepõem o env", () => {
    const config = parseConfig(["--commit", NEWER, "--timeout", "30", "--interval", "2"], { HUB_URL: "https://x.example", DEPLOY_SHA: EXPECTED, VERIFY_TIMEOUT_S: "900" });
    expect(config).toMatchObject({ expected: NEWER, timeoutMs: 30_000, intervalMs: 2_000 });
  });

  it("recusa URL inválida sem ecoar o valor", () => {
    const config = parseConfig([], { HUB_URL: "ftp://segredo-do-painel.example", DEPLOY_SHA: EXPECTED });
    expect(config.errors.join(" ")).toContain("HUB_URL ausente ou inválida");
    expect(config.errors.join(" ")).not.toContain("segredo-do-painel");
  });

  it("sem HUB_URL ou sem commit, acusa os dois", () => {
    expect(parseConfig([], {}).errors).toHaveLength(2);
  });
});

describe("runCli (TASK-100, saída nunca traz a URL base)", () => {
  it("falha de rede com a URL configurada não aparece em nenhuma linha de saída", async () => {
    const base = await closedPortUrl();
    const port = new URL(base).port;
    const out = [];
    const code = await runCli({
      argv: [],
      env: { HUB_URL: base, DEPLOY_SHA: EXPECTED, VERIFY_TIMEOUT_S: "0.05", VERIFY_INTERVAL_S: "0.01" },
      log: (...m) => out.push(m.join(" ")),
      err: (...m) => out.push(m.join(" ")),
    });
    const text = out.join("\n");
    expect(code).toBe(1);
    expect(text).toContain("Prazo de");
    expect(text).toContain(EXPECTED.slice(0, 7));
    expect(text).not.toContain(base);
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain(port);
  });

  it("configuração inválida sai com 2 sem eco do valor da URL", async () => {
    const out = [];
    const code = await runCli({ argv: [], env: { HUB_URL: "nao-e-url-segredo", DEPLOY_SHA: EXPECTED }, log: (...m) => out.push(m.join(" ")), err: (...m) => out.push(m.join(" ")) });
    expect(code).toBe(2);
    expect(out.join("\n")).not.toContain("nao-e-url-segredo");
  });

  it("produção no commit esperado sai com 0 e informa a versão confirmada", async () => {
    const fake = fakeProduction(() => json(EXPECTED));
    const base = await listen(fake.server);
    const out = [];
    try {
      const code = await runCli({ argv: [], env: { HUB_URL: base, DEPLOY_SHA: EXPECTED }, log: (...m) => out.push(m.join(" ")), err: (...m) => out.push(m.join(" ")) });
      expect(code).toBe(0);
      expect(out.join("\n")).toContain("Versão confirmada no ar: aaaaaaa");
      expect(out.join("\n")).not.toContain(base);
    } finally {
      fake.server.close();
    }
  });
});

describe("errorCode via fetchRunningCommit (TASK-100, erro de rede sem host)", () => {
  it("recusa de conexão vira o código ECONNREFUSED, sem host nem porta", async () => {
    const base = await closedPortUrl();
    const result = await fetchRunningCommit(base);
    expect(result).toEqual({ ok: false, reason: "sem resposta (ECONNREFUSED)" });
    expect(result.reason).not.toContain(new URL(base).port);
  });
});
