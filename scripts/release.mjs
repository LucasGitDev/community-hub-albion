#!/usr/bin/env node
/**
 * Corte de versão (TASK-101). Sem dependência nova: só git e texto.
 *
 *   node scripts/release.mjs patch|minor|major   move [Unreleased] para [X.Y.Z] - AAAA-MM-DD, sobe o
 *                                               package.json da raiz e cria o commit `chore(release): vX.Y.Z`.
 *                                               Não faz push.
 *   node scripts/release.mjs tag                cria a tag anotada vX.Y.Z no commit que pôs essa versão no
 *                                               package.json de origin/main e faz push só da tag.
 *
 * Por que a tag é um passo separado: a main só recebe por PR com rebase, que muda o SHA do commit de
 * release. A tag tem de apontar para o SHA que existe na main depois do merge, então só faz sentido depois.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const UNRELEASED_HEADER = /^## \[Unreleased\]\s*$/;
const ANY_H2 = /^## /;

/** Sobe a versão semântica. Versão que não é X.Y.Z vira erro: o corte não adivinha. */
export function bumpVersion(current, kind) {
  const m = SEMVER.exec(current);
  if (!m) throw new Error(`versão atual "${current}" não é X.Y.Z`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  if (kind === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`tipo de release desconhecido: "${kind}" (use patch, minor ou major)`);
}

/** Data de hoje em Brasília, AAAA-MM-DD (o dia do lançamento é o do painel, não o do servidor de CI). */
export function brazilDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Quantos itens (`- ...`) a seção [Unreleased] tem. Sem seção = 0. */
export function unreleasedItemCount(text) {
  return unreleasedBody(text.split("\n")).lines.filter((line) => /^- /.test(line)).length;
}

function unreleasedBody(lines) {
  const start = lines.findIndex((line) => UNRELEASED_HEADER.test(line));
  if (start === -1) return { start: -1, end: -1, lines: [] };
  let end = lines.findIndex((line, i) => i > start && ANY_H2.test(line));
  if (end === -1) end = lines.length;
  return { start, end, lines: lines.slice(start + 1, end) };
}

/**
 * Função pura: move o conteúdo de [Unreleased] para `[version] - date` e deixa um [Unreleased] vazio no
 * topo. Sem item pendente, lança erro: corte vazio não gera release.
 */
export function cutChangelog(text, version, date) {
  const lines = text.split("\n");
  const { start, end, lines: body } = unreleasedBody(lines);
  if (start === -1) throw new Error("CHANGELOG.md sem seção ## [Unreleased]");
  if (!body.some((line) => /^- /.test(line))) throw new Error("[Unreleased] sem nenhum item: nada para lançar");
  const head = lines.slice(0, start);
  const tail = lines.slice(end);
  return [...head, "## [Unreleased]", "", `## [${version}] - ${date}`, ...body, ...tail].join("\n");
}

/** Troca só o campo "version" da raiz, sem reformatar o resto do package.json. */
export function setPackageVersion(raw, version) {
  const next = raw.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`);
  if (next === raw && !raw.includes(`"version": "${version}"`)) throw new Error("package.json sem campo version");
  return next;
}

/**
 * Função pura: dado o histórico de package.json (do mais antigo para o mais novo, com a versão em cada
 * commit), devolve o SHA do primeiro commit em que a versão apareceu. Se a versão voltou depois, ainda
 * vale o primeiro: é o commit que a pôs no ar.
 */
export function findReleaseCommit(entries, version) {
  const hit = entries.find((entry) => entry.version === version);
  return hit ? hit.sha : null;
}

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

function must(result, what) {
  if (!result.ok) throw new Error(`${what}: ${result.err || result.out}`);
  return result.out;
}

/** Corta a versão: checagens, arquivos, commit local. Devolve a versão nova. */
export function releaseCut({ kind, root = process.cwd(), now = new Date() }) {
  if (must(git(["status", "--porcelain"], root), "git status") !== "") {
    throw new Error("árvore com mudanças pendentes: faça commit ou stash antes de cortar a versão");
  }
  const pkgPath = join(root, "package.json");
  const pkgRaw = readFileSync(pkgPath, "utf8");
  const current = JSON.parse(pkgRaw).version;
  const next = bumpVersion(current, kind);

  const changelogPath = join(root, "CHANGELOG.md");
  const changelog = readFileSync(changelogPath, "utf8");
  writeFileSync(changelogPath, cutChangelog(changelog, next, brazilDate(now)));
  writeFileSync(pkgPath, setPackageVersion(pkgRaw, next));

  must(git(["add", "CHANGELOG.md", "package.json"], root), "git add");
  must(git(["commit", "-m", `chore(release): v${next}`], root), "git commit");
  return next;
}

/**
 * Cria a tag anotada `vX.Y.Z` no commit de origin/main que pôs essa versão e faz push só da tag. Se a tag
 * já existe (local ou no remoto), avisa e sai sem erro. Devolve o status para quem chamou.
 */
export function releaseTag({ root = process.cwd(), push = true, log = console.log } = {}) {
  const pkgVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const tag = `v${pkgVersion}`;

  must(git(["fetch", "origin", "main"], root), "git fetch origin main");

  const localTag = git(["rev-parse", "-q", "--verify", `refs/tags/${tag}`], root);
  const remoteTag = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`], root);
  if (localTag.ok || remoteTag.out !== "") {
    log(`release: a tag ${tag} já existe, nada a fazer.`);
    return { status: "exists", tag };
  }

  const shas = must(git(["rev-list", "--reverse", "origin/main", "--", "package.json"], root), "git rev-list").split("\n").filter(Boolean);
  const entries = shas.map((sha) => {
    const raw = git(["show", `${sha}:package.json`], root);
    try {
      return { sha, version: raw.ok ? (JSON.parse(raw.out).version ?? null) : null };
    } catch {
      return { sha, version: null };
    }
  });
  const sha = findReleaseCommit(entries, pkgVersion);
  if (!sha) throw new Error(`nenhum commit em origin/main pôs a versão ${pkgVersion} no package.json`);

  must(git(["tag", "-a", tag, "-m", `Release ${tag}`, sha], root), "git tag");
  if (push) must(git(["push", "origin", tag], root), "git push da tag");
  log(`release: tag ${tag} em ${sha.slice(0, 7)}${push ? ", enviada ao origin" : ""}.`);
  return { status: "created", tag, sha };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const arg = process.argv[2];
  try {
    if (arg === "tag") {
      releaseTag();
    } else if (arg === "patch" || arg === "minor" || arg === "major") {
      const version = releaseCut({ kind: arg });
      console.log(`release: versão ${version} cortada. Commit local criado, sem push: abra o PR e depois rode pnpm release tag.`);
    } else {
      console.error("uso: pnpm release <patch|minor|major> | pnpm release tag");
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
