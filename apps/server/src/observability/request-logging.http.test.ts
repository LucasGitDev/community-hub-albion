import "reflect-metadata";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller, Get, Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { configureApp } from "../app.module.js";
import { DB_HANDLE } from "../db/db.module.js";
import { HealthController } from "../health/health.controller.js";
import { listenLocal } from "../testing/listen-local.js";

/** Rotas de propósito. A do callback tem o mesmo caminho do OAuth, mas não é o AuthController. */
@Controller("teste-log")
class LogTestController {
  @Get("ok")
  ok() {
    return { ok: true };
  }

  @Get("inesperado")
  inesperado(): never {
    throw new Error("falha interna");
  }
}

@Controller("auth/discord")
class CallbackStubController {
  @Get("callback")
  callback() {
    return { received: true };
  }
}

/** Banco controlável: o health vê o que o teste disser. */
const dbState = { dbUp: true };
const fakeHandle = {
  db: {
    execute: async () => {
      if (!dbState.dbUp) throw new Error("banco fora");
      return [{ ok: 1 }];
    },
  },
};

const captured: string[] = [];

async function buildApp(webDistDir?: string): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [LogTestController, CallbackStubController, HealthController],
    providers: [{ provide: DB_HANDLE, useValue: fakeHandle }],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), { webDistDir });
  await listenLocal(app);
  return app;
}

describe("log de requisição (TASK-104, AC#4)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        captured.push(args.map(String).join(" | "));
      });
    }
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    captured.length = 0;
    dbState.dbUp = true;
  });

  it("requisição da API gera uma linha com método, rota, status, duração e identificador", async () => {
    await request(app.getHttpServer()).get("/api/teste-log/ok");

    const line = captured.find((l) => l.startsWith("GET /api/teste-log/ok 200 "));
    expect(line).toMatch(/^GET \/api\/teste-log\/ok 200 \d+\.\d+ms id=[0-9a-f]{8}$/);
  });

  it("o identificador do log é o mesmo da resposta 500, e vem do servidor (header do cliente é ignorado)", async () => {
    const res = await request(app.getHttpServer()).get("/api/teste-log/inesperado").set("X-Request-Id", "forjado1");

    expect(res.status).toBe(500);
    const id = (res.body.message as string).slice(-8);
    expect(id).not.toBe("forjado1");
    expect(captured.some((l) => l.startsWith("GET /api/teste-log/inesperado 500 ") && l.endsWith(`id=${id}`))).toBe(true);
    expect(captured.join("\n")).not.toContain("forjado1");
  });

  it("callback do OAuth: a linha mostra só a rota, sem code, state, cookie nem header com segredo", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/auth/discord/callback?code=CODIGO-SECRETO-123&state=ESTADO-SECRETO-456")
      .set("Cookie", "ah_oauth_state=ESTADO-SECRETO-456; sessao=COOKIE-SECRETO-789")
      .set("x-maintenance-token", "TOKEN-SECRETO-000")
      .set("Authorization", "Bearer AUTH-SECRETO-111");

    expect(res.status).toBe(200);
    const all = captured.join("\n");
    expect(all).toContain("GET /api/auth/discord/callback 200 ");
    for (const secret of ["CODIGO-SECRETO-123", "ESTADO-SECRETO-456", "COOKIE-SECRETO-789", "TOKEN-SECRETO-000", "AUTH-SECRETO-111", "ah_oauth_state", "code=", "state="]) {
      expect(all).not.toContain(secret);
    }
  });

  it("health saudável não gera linha; health com banco fora gera (warn)", async () => {
    await request(app.getHttpServer()).get("/api/health");
    expect(captured.filter((l) => l.includes("/api/health"))).toEqual([]);

    dbState.dbUp = false;
    const res = await request(app.getHttpServer()).get("/api/health");
    expect(res.status).toBe(503);
    expect(captured.some((l) => l.startsWith("GET /api/health 503 "))).toBe(true);
  });
});

describe("log de requisição: estáticos e SPA ficam fora", () => {
  let app: INestApplication;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hub-spa-log-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>x</title>");
    writeFileSync(join(dir, "app.js"), "console.log(1)");
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        captured.push(args.map(String).join(" | "));
      });
    }
    app = await buildApp(dir);
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    captured.length = 0;
  });

  it("arquivo estático e rota da SPA não geram linha de log", async () => {
    expect((await request(app.getHttpServer()).get("/app.js")).status).toBe(200);
    expect((await request(app.getHttpServer()).get("/carteira")).status).toBe(200);
    expect(captured).toEqual([]);
  });
});
