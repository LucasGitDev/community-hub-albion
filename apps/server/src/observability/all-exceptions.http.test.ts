import "reflect-metadata";
import { BadRequestException, Controller, Get, Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { configureApp } from "../app.module.js";

/** Rotas de propósito: uma falha inesperada, uma HttpException conhecida. Só existem neste teste. */
@Controller("teste-erro")
class ErroController {
  @Get("inesperado")
  inesperado(): never {
    throw new Error("detalhe interno: string de conexão postgres://usuario:senha@host/db");
  }

  @Get("conhecido")
  conhecido(): never {
    throw new BadRequestException("link inválido");
  }
}

describe("filtro global via HTTP (TASK-104, AC#3)", () => {
  let app: INestApplication;
  const errors: unknown[][] = [];
  const warns: unknown[][] = [];

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    vi.spyOn(Logger.prototype, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(args);
    });
    const moduleRef = await Test.createTestingModule({ controllers: [ErroController] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it("falha inesperada responde 500 genérico com identificador, e o log traz rota, status e o mesmo identificador", async () => {
    errors.length = 0;
    const res = await request(app.getHttpServer()).get("/api/teste-erro/inesperado?x=1");

    expect(res.status).toBe(500);
    expect(res.body.statusCode).toBe(500);
    expect(res.body.message).toMatch(/^Erro interno do servidor\. Identificador: [0-9a-f]{8}$/);
    expect(JSON.stringify(res.body)).not.toContain("postgres://");
    expect(JSON.stringify(res.body)).not.toContain("detalhe interno");

    const id = (res.body.message as string).slice(-8);
    const line = String(errors.find((args) => String(args[0]).includes(`id=${id}`))?.[0]);
    expect(line).toBe(`GET /api/teste-erro/inesperado -> 500 | id=${id}`);
  });

  it("HttpException conhecida mantém status, corpo e mensagem PT-BR exatos", async () => {
    const res = await request(app.getHttpServer()).get("/api/teste-erro/conhecido");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "link inválido", error: "Bad Request", statusCode: 400 });
  });

  it("404 de rota inexistente segue o corpo padrão do Nest, sem identificador", async () => {
    const res = await request(app.getHttpServer()).get("/api/nao-existe");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Cannot GET /api/nao-existe", error: "Not Found", statusCode: 404 });
    expect(warns.some((args) => String(args[0]).startsWith("GET /api/nao-existe -> 404"))).toBe(true);
  });
});
