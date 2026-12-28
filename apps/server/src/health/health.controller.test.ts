import { createDb, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import type { Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEALTH_DB_TIMEOUT_MS, HealthController, pingWithin } from "./health.controller.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

function resStub() {
  return { status: vi.fn().mockReturnThis() } as unknown as Response & { status: ReturnType<typeof vi.fn> };
}

/** Banco que nunca responde: simula o select 1 preso (banco travado). */
const hungHandle = { db: { execute: () => new Promise<never>(() => undefined) } } as unknown as DbHandle;
const healthyHandle = { db: { execute: async () => [{ ok: 1 }] } } as unknown as DbHandle;

describe("health (TASK-104, AC#1)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("banco que não responde vira 503 db down depois do teto de 3s, não fica pendurado", async () => {
    vi.useFakeTimers();
    const res = resStub();
    const pending = new HealthController(hungHandle).check(res);

    await vi.advanceTimersByTimeAsync(HEALTH_DB_TIMEOUT_MS);

    await expect(pending).resolves.toEqual({ status: "degraded", db: "down", bot: "offline" });
    expect(res.status).toHaveBeenCalledWith(503);
    expect(HEALTH_DB_TIMEOUT_MS).toBe(3000);
  });

  it("resposta rápida não deixa timer pendente", async () => {
    vi.useFakeTimers();
    const res = resStub();
    const report = await new HealthController(healthyHandle).check(res);

    expect(report).toEqual({ status: "ok", db: "up", bot: "offline" });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pingWithin limpa o timer quando o ping ganha da corrida", async () => {
    vi.useFakeTimers();
    await expect(pingWithin(healthyHandle.db, 60_000)).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe.skipIf(!baseUrl)("contra Postgres real", () => {
    it("com a única conexão do pool ocupada por pg_sleep, o health responde 503 em menos de 4s", async () => {
      const handle = createDb(baseUrl!, { max: 1 });
      const busy = handle.db.execute(sql`select pg_sleep(6)`).catch(() => undefined);
      try {
        const res = resStub();
        const started = Date.now();
        const report = await new HealthController(handle).check(res);
        const elapsed = Date.now() - started;

        expect(report).toEqual({ status: "degraded", db: "down", bot: "offline" });
        expect(res.status).toHaveBeenCalledWith(503);
        expect(elapsed).toBeGreaterThanOrEqual(HEALTH_DB_TIMEOUT_MS - 100);
        expect(elapsed).toBeLessThan(4000);
      } finally {
        await busy;
        await handle.close();
      }
    }, 20_000);
  });
});
