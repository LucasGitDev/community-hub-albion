import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brazilDate, bumpVersion, cutChangelog, findReleaseCommit, releaseCut, releaseTag, setPackageVersion, unreleasedItemCount } from "./release.mjs";

const CHANGELOG = `# Changelog

## [Unreleased]

### Adicionado

- Item novo um.
- Item novo dois
  com continuação.

## [1.0.0] - 2026-12-29

### Adicionado

- Primeira versão.
`;

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Repositório temporário com identidade local, para os testes de git. */
function tempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "teste@example.com"]);
  git(dir, ["config", "user.name", "Teste"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  return dir;
}

function commitFiles(dir, files, message) {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

const pkg = (version) => `{\n  "name": "x",\n  "version": "${version}"\n}\n`;

describe("bumpVersion (corte de versão)", () => {
  it("sobe patch, minor e major zerando o que vem depois", () => {
    expect(bumpVersion("1.0.0", "patch")).toBe("1.0.1");
    expect(bumpVersion("1.4.9", "minor")).toBe("1.5.0");
    expect(bumpVersion("1.4.9", "major")).toBe("2.0.0");
  });

  it("recusa versão que não é X.Y.Z e tipo desconhecido", () => {
    expect(() => bumpVersion("0.1.0-dev", "patch")).toThrow(/não é X\.Y\.Z/);
    expect(() => bumpVersion("1.0.0", "gigante")).toThrow(/desconhecido/);
  });
});

describe("brazilDate", () => {
  it("usa o dia de Brasília, não o UTC (02:30 UTC ainda é dia anterior)", () => {
    expect(brazilDate(new Date("2026-12-29T02:30:00Z"))).toBe("2026-12-28");
    expect(brazilDate(new Date("2026-12-29T15:00:00Z"))).toBe("2026-12-29");
  });
});

describe("cutChangelog (texto puro)", () => {
  it("move os itens de [Unreleased] para a versão nova e deixa [Unreleased] vazio no topo", () => {
    const cut = cutChangelog(CHANGELOG, "1.1.0", "2027-01-05");
    expect(cut).toContain("## [Unreleased]\n\n## [1.1.0] - 2027-01-05\n\n### Adicionado\n\n- Item novo um.\n- Item novo dois\n  com continuação.\n");
    expect(cut.indexOf("## [1.1.0]")).toBeLessThan(cut.indexOf("## [1.0.0]"));
    expect(unreleasedItemCount(cut)).toBe(0);
    expect(cut).toContain("- Primeira versão.");
  });

  it("sem item pendente, recusa o corte", () => {
    expect(() => cutChangelog("## [Unreleased]\n\n## [1.0.0] - 2026-12-29\n", "1.0.1", "2027-01-05")).toThrow(/nenhum item/);
  });

  it("sem seção [Unreleased], recusa", () => {
    expect(() => cutChangelog("# Changelog\n\n## [1.0.0] - 2026-12-29\n\n- x\n", "1.0.1", "2027-01-05")).toThrow(/sem seção/);
  });

  it("conta só itens da seção pendente", () => {
    expect(unreleasedItemCount(CHANGELOG)).toBe(2);
  });
});

describe("setPackageVersion", () => {
  it("troca só o campo version, sem mexer no resto do arquivo", () => {
    expect(setPackageVersion(pkg("1.0.0"), "1.0.1")).toBe(pkg("1.0.1"));
  });
});

describe("findReleaseCommit (commit que pôs a versão)", () => {
  it("devolve o primeiro commit com a versão, não o último", () => {
    const entries = [
      { sha: "a", version: "0.9.0" },
      { sha: "b", version: "1.0.0" },
      { sha: "c", version: "1.0.1" },
      { sha: "d", version: "1.0.0" },
    ];
    expect(findReleaseCommit(entries, "1.0.0")).toBe("b");
    expect(findReleaseCommit(entries, "2.0.0")).toBeNull();
  });
});

describe("releaseCut em repositório temporário", () => {
  it("corta, sobe o package.json e cria o commit chore(release) sem push", () => {
    const dir = tempRepo();
    commitFiles(dir, { "CHANGELOG.md": CHANGELOG, "package.json": pkg("1.0.0") }, "feat: base");

    const next = releaseCut({ kind: "minor", root: dir, now: new Date("2027-01-05T15:00:00Z") });

    expect(next).toBe("1.1.0");
    expect(git(dir, ["log", "-1", "--format=%s"])).toBe("chore(release): v1.1.0");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(pkg("1.1.0"));
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toContain("## [1.1.0] - 2027-01-05");
    expect(git(dir, ["status", "--porcelain"])).toBe("");
  });

  it("recusa árvore suja e changelog sem item, sem tocar em nada", () => {
    const dir = tempRepo();
    commitFiles(dir, { "CHANGELOG.md": "## [Unreleased]\n\n## [1.0.0] - 2026-12-29\n", "package.json": pkg("1.0.0") }, "feat: base");
    writeFileSync(join(dir, "solto.txt"), "x");
    expect(() => releaseCut({ kind: "patch", root: dir })).toThrow(/pendentes/);
    git(dir, ["clean", "-fdq"]);
    expect(() => releaseCut({ kind: "patch", root: dir })).toThrow(/nenhum item/);
    expect(git(dir, ["rev-list", "--count", "HEAD"])).toBe("1");
  });
});

describe("releaseTag em repositório temporário com remoto", () => {
  it("cria a tag anotada no commit que pôs a versão (não no HEAD) e faz push só da tag", () => {
    const remote = mkdtempSync(join(tmpdir(), "release-remote-"));
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const dir = tempRepo();
    git(dir, ["remote", "add", "origin", remote]);
    commitFiles(dir, { "package.json": pkg("1.0.0"), "CHANGELOG.md": CHANGELOG }, "feat: base");
    const releaseSha = commitFiles(dir, { "package.json": pkg("1.0.1") }, "chore(release): v1.0.1");
    commitFiles(dir, { "outro.txt": "depois do release" }, "docs: algo depois");
    git(dir, ["push", "-q", "origin", "main"]);

    const logs = [];
    const result = releaseTag({ root: dir, log: (m) => logs.push(m) });

    expect(result).toEqual({ status: "created", tag: "v1.0.1", sha: releaseSha });
    expect(git(dir, ["cat-file", "-t", "refs/tags/v1.0.1"])).toBe("tag");
    expect(git(dir, ["rev-parse", "v1.0.1^{commit}"])).toBe(releaseSha);
    expect(git(remote, ["tag", "-l", "v1.0.1"])).toBe("v1.0.1");
  });

  it("se a tag já existe, avisa e sai sem erro", () => {
    const remote = mkdtempSync(join(tmpdir(), "release-remote-"));
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const dir = tempRepo();
    git(dir, ["remote", "add", "origin", remote]);
    commitFiles(dir, { "package.json": pkg("1.0.0") }, "feat: base");
    git(dir, ["push", "-q", "origin", "main"]);
    releaseTag({ root: dir, log: () => {} });

    const logs = [];
    const again = releaseTag({ root: dir, log: (m) => logs.push(m) });
    expect(again).toEqual({ status: "exists", tag: "v1.0.0" });
    expect(logs[0]).toMatch(/já existe/);
  });

  it("sem commit que tenha posto a versão no origin/main, falha com mensagem clara", () => {
    const remote = mkdtempSync(join(tmpdir(), "release-remote-"));
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const dir = tempRepo();
    git(dir, ["remote", "add", "origin", remote]);
    commitFiles(dir, { "package.json": pkg("1.0.0") }, "feat: base");
    git(dir, ["push", "-q", "origin", "main"]);
    writeFileSync(join(dir, "package.json"), pkg("9.9.9"));
    git(dir, ["commit", "-qam", "chore: sem push"]);
    expect(() => releaseTag({ root: dir, log: () => {} })).toThrow(/nenhum commit em origin\/main/);
  });
});
