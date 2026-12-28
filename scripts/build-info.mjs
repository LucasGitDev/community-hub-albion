#!/usr/bin/env node
/**
 * Informações do build da imagem (TASK-100): versão, commit e data. Fonte única para o deploy pelo
 * Actions, pelo pipeline local e pelo gate. Saem como build-args (APP_VERSION, APP_COMMIT, APP_BUILT_AT).
 *
 *   node scripts/build-info.mjs         imprime KEY=valor, uma por linha (o workflow manda para $GITHUB_ENV)
 *
 * A data é a do COMMIT, não a do build: o mesmo commit gera a mesma APP_BUILT_AT nas duas
 * arquiteturas (amd64 e arm64 rodam em runners diferentes) e em qualquer reexecução.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Função pura: monta os três valores. Data inválida ou ausente vira "" (a API expõe null). */
export function buildInfo({ sha, version, committedAt }) {
  const when = new Date(committedAt ?? "");
  return {
    APP_VERSION: version ?? "",
    APP_COMMIT: sha ?? "",
    APP_BUILT_AT: Number.isNaN(when.getTime()) ? "" : when.toISOString(),
  };
}

/** Args do `docker build` a partir de buildInfo. */
export function buildArgs(info) {
  return Object.entries(info).map(([key, value]) => `--build-arg ${key}=${value}`).join(" ");
}

function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** Lê o `version` do package.json da raiz. Falha de leitura vira "" (a API expõe null). */
export function readRootVersion(path = "package.json") {
  try {
    return JSON.parse(readFileSync(path, "utf8")).version ?? "";
  } catch {
    return "";
  }
}

/** Valores reais do repositório para um commit (padrão: HEAD). */
export function currentBuildInfo(sha = git(["rev-parse", "HEAD"])) {
  return buildInfo({ sha, version: readRootVersion(), committedAt: git(["show", "-s", "--format=%cI", sha]) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [key, value] of Object.entries(currentBuildInfo())) console.log(`${key}=${value}`);
}
