import "reflect-metadata";
import { SchedulerRegistry } from "@nestjs/schedule";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STALE_WITHDRAWAL_ROUTINE, WithdrawalStaleScheduler } from "./withdrawal-stale.scheduler.js";
import type { WithdrawalStaleAlertService } from "./withdrawal-stale.service.js";

/** Agenda do saque parado (TASK-109): uma passada logo após subir, outra a cada intervalo, nada depois de parar. */
describe("agenda do saque parado", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup() {
    const pass = vi.fn(async () => 0);
    const registry = new SchedulerRegistry();
    const scheduler = new WithdrawalStaleScheduler({ pass } as unknown as WithdrawalStaleAlertService, { intervalMs: 1_000, bootDelayMs: 100 }, registry);
    return { pass, registry, scheduler };
  }

  it("roda depois do boot e a cada intervalo, e subir duas vezes não duplica", async () => {
    const { pass, registry, scheduler } = setup();
    scheduler.onApplicationBootstrap();
    scheduler.start();
    expect(registry.getIntervals()).toEqual([STALE_WITHDRAWAL_ROUTINE]);
    expect(pass).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(900);
    expect(pass).toHaveBeenCalledTimes(2);
    scheduler.onApplicationShutdown();
  });

  it("parar antes do boot terminar não deixa nenhuma passada para trás", async () => {
    const { pass, registry, scheduler } = setup();
    scheduler.onApplicationBootstrap();
    scheduler.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pass).not.toHaveBeenCalled();
    expect(registry.getIntervals()).toEqual([]);
  });
});
