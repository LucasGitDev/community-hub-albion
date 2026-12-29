// Mantém o Mac acordado enquanto o gate roda (TASK-105).
//
// Com o usuário ausente o macOS entra em idle sleep no meio do gate: os processos congelam por minutos e, no
// wake, os timers disparam juntos e testes estouram o timeout com o Postgres ocioso. `caffeinate -i -w <pid>`
// segura o idle sleep só até o processo do gate sair. Best-effort: sem o binário, ou fora do macOS, não faz nada
// e a falha do próprio caffeinate nunca reprova o gate.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export const CAFFEINATE_PATH = "/usr/bin/caffeinate";

/** Comando que mantém o sistema acordado até `pid` sair, ou null quando não se aplica. Pura, para teste. */
export function keepAwakeCommand({ platform, pid, binaryExists }) {
  if (platform !== "darwin" || !binaryExists) return null;
  return { command: CAFFEINATE_PATH, args: ["-i", "-w", String(pid)] };
}

/** Inicia o caffeinate para o processo atual. Nunca lança e nunca espera: erro é engolido de propósito. */
export function keepAwake({ platform = process.platform, pid = process.pid } = {}) {
  const plan = keepAwakeCommand({ platform, pid, binaryExists: existsSync(CAFFEINATE_PATH) });
  if (!plan) return false;
  try {
    spawn(plan.command, plan.args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    return true;
  } catch {
    return false;
  }
}
