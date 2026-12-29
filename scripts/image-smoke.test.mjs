import { describe, expect, it } from "vitest";
import { waitForSmoke } from "./image-smoke.mjs";

/** Relógio e sono falsos: o teste anda o tempo sem esperar de verdade. */
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: (ms) => (t += ms) };
}

const running = "running\n";

describe("waitForSmoke (TASK-105)", () => {
  it("espera a imagem responder e para na primeira resposta", () => {
    const clock = fakeClock();
    const answers = [1, 7, 0]; // 1 e 7 = ainda não responde; 0 = respondeu
    const probe = (cmd) => (cmd.includes("inspect") ? { code: 0, output: running } : { code: answers.shift(), output: "" });
    const result = waitForSmoke("c1", "4000", { probe, sleep: clock.sleep, now: clock.now });
    expect(result).toEqual({ ready: true, died: false, reason: "" });
    expect(clock.now()).toBe(2_000);
  });

  it("container que morreu reprova na hora, sem esperar os 90 s", () => {
    const clock = fakeClock();
    const probe = (cmd) => (cmd.includes("inspect") ? { code: 0, output: "exited\n" } : { code: 7, output: "" });
    const result = waitForSmoke("c1", "4000", { probe, sleep: clock.sleep, now: clock.now });
    expect(result.ready).toBe(false);
    expect(result.died).toBe(true);
    expect(result.reason).toContain("exited");
    expect(clock.now()).toBe(0);
  });

  it("sem resposta, desiste em 90 s e diz o motivo", () => {
    const clock = fakeClock();
    const probe = (cmd) => (cmd.includes("inspect") ? { code: 0, output: running } : { code: 7, output: "" });
    const result = waitForSmoke("c1", "4000", { probe, sleep: clock.sleep, now: clock.now });
    expect(result).toEqual({ ready: false, died: false, reason: "não respondeu em 90 s" });
    expect(clock.now()).toBeGreaterThanOrEqual(90_000);
  });
});
