// Espera de prontidão do smoke da imagem (TASK-105). Usado por scripts/quality-gate.mjs (check `image`).
import { spawnSync } from "node:child_process";

/** Sono síncrono de `ms`, sem processo filho: o gate é um script só. */
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Comando sem imprimir nada: o laço de espera não pode encher o log. */
function quiet(cmd) {
  const r = spawnSync(cmd, { shell: true, encoding: "utf8" });
  return { code: r.status ?? 1, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** TASK-105: espera até 90 s a imagem responder, em tentativas de 1 s. Para na primeira resposta; container que morreu reprova na hora. */
export function waitForSmoke(name, port, { timeoutMs = 90_000, sleep = sleepSync, probe = quiet, now = Date.now } = {}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const state = probe(`docker inspect -f '{{.State.Status}}' ${name}`).output.trim();
    if (state !== "running") return { ready: false, died: true, reason: `container parou antes de responder (estado: ${state || "desconhecido"})` };
    if (probe(`curl -sf --max-time 2 -o /dev/null http://127.0.0.1:${port}/`).code === 0) return { ready: true, died: false, reason: "" };
    sleep(1000);
  }
  return { ready: false, died: false, reason: "não respondeu em 90 s" };
}

