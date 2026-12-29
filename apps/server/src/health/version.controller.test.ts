import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { VersionController } from "./version.controller.js";
import { listenLocal } from "../testing/listen-local.js";

const KEYS = ["APP_VERSION", "APP_COMMIT", "APP_BUILT_AT"] as const;

describe("GET /api/version (TASK-100)", () => {
  let app: INestApplication;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [VersionController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix("api");
    await listenLocal(app);
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it("sem as variáveis responde 200 com tudo null (dev e testes)", async () => {
    for (const key of KEYS) delete process.env[key];
    const res = await request(app.getHttpServer()).get("/api/version");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ version: null, commit: null, builtAt: null });
  });

  it("com as variáveis do build responde versão, commit e data, lidas em tempo de execução", async () => {
    process.env.APP_VERSION = "0.1.0";
    process.env.APP_COMMIT = "6a7c7d3f0e1b2c3d4e5f60718293a4b5c6d7e8f9";
    process.env.APP_BUILT_AT = "2026-12-28T13:50:00.000Z";
    const res = await request(app.getHttpServer()).get("/api/version");
    expect(res.body).toEqual({ version: "0.1.0", commit: "6a7c7d3f0e1b2c3d4e5f60718293a4b5c6d7e8f9", builtAt: "2026-12-28T13:50:00.000Z" });
  });

  it("não exige login: responde sem cookie de sessão", async () => {
    const res = await request(app.getHttpServer()).get("/api/version");
    expect(res.status).toBe(200);
  });
});
