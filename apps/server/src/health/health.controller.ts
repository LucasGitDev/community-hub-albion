import { Controller, Get, Inject, Optional, Res } from "@nestjs/common";
import { ping, type Database, type DbHandle } from "@albion-hub/db";
import { Client } from "discord.js";
import type { Response } from "express";
import { DB_HANDLE } from "../db/db.module.js";
import { buildHealth, type HealthReport } from "../domain/health.js";

/**
 * Teto do ping do banco no health. Sem ele, o `select 1` fica na fila do pool atrás de qualquer query
 * em andamento e o /api/health só responde quando a fila drena (minutos com o banco travado). Estourou
 * o teto → 503 "db down", que é o que o healthcheck do Docker precisa ver.
 */
export const HEALTH_DB_TIMEOUT_MS = 3000;

/** Ping com prazo. O timer é cancelado sempre: resposta rápida não deixa timer pendurado no event loop. */
export async function pingWithin(db: Database, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([ping(db), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

@Controller("health")
export class HealthController {
  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Optional() @Inject(Client) private readonly client?: Client,
  ) {}

  /** 200 com banco up, 503 com banco down ou sem resposta em 3s (healthcheck do Docker usa o status). */
  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthReport> {
    const report = buildHealth({ dbUp: await pingWithin(this.handle.db, HEALTH_DB_TIMEOUT_MS), botReady: this.client?.isReady() ?? false });
    res.status(report.status === "ok" ? 200 : 503);
    return report;
  }
}
