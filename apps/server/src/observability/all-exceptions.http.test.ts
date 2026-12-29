import "reflect-metadata";
import { BadRequestException, Body, Controller, Get, Logger, Post, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { configureApp } from "../app.module.js";
import { listenLocal } from "../testing/listen-local.js";

/** Rotas de propósito: uma falha inesperada, uma HttpException conhecida. Só existem neste teste. */
@Controller("teste-erro")
class ErrorController {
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
    const moduleRef = await Test.createTestingModule({ controllers: [ErrorController] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await listenLocal(app);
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

/** Controller de eco: aceita corpo JSON e não faz nada com ele. Só existe para os testes de paridade. */
@Controller("eco")
class EchoController {
  @Post()
  eco(@Body() body: unknown) {
    return { received: body };
  }

  @Get("http-errors")
  httpErrors(): never {
    throw httpErrorsShapedError(413, "request entity too large");
  }
}

/** Mesma forma que o pacote http-errors produz (é o que o body-parser e o express lançam). */
function httpErrorsShapedError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status, statusCode: status, expose: status < 500, type: "entity.too.large" });
}

/**
 * Paridade com o Nest puro: o mesmo request contra um app sem o filtro (só o prefixo /api) e contra o app
 * configurado. Status e corpo têm que ser idênticos, então o teste não depende de valor escrito à mão.
 */
describe("filtro não muda respostas que o Nest já dava (TASK-104, AC#3)", () => {
  let plain: INestApplication;
  let filtered: INestApplication;

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({ controllers: [EchoController, ErrorController] }).compile();
    plain = moduleRef.createNestApplication({ logger: false });
    plain.setGlobalPrefix("api");
    await listenLocal(plain);
    filtered = configureApp((await Test.createTestingModule({ controllers: [EchoController, ErrorController] }).compile()).createNestApplication({ logger: false }));
    await listenLocal(filtered);
  });

  afterAll(async () => {
    await plain.close();
    await filtered.close();
    vi.restoreAllMocks();
  });

  const cases: [string, (app: INestApplication) => request.Test][] = [
    ["JSON acima de 100 KB", (app) => request(app.getHttpServer()).post("/api/eco").set("content-type", "application/json").send(JSON.stringify({ texto: "x".repeat(120_000) }))],
    ["JSON malformado", (app) => request(app.getHttpServer()).post("/api/eco").set("content-type", "application/json").send('{"a":')],
    ["URL com % inválido", (app) => request(app.getHttpServer()).get("/api/%E0%A4%A")],
    ["erro no formato http-errors (413) lançado pela rota", (app) => request(app.getHttpServer()).get("/api/eco/http-errors")],
  ];

  it.each(cases)("%s: status e corpo iguais aos do Nest sem o filtro", async (_name, send) => {
    const before = await send(plain);
    const after = await send(filtered);

    expect(after.status).toBe(before.status);
    expect(after.body).toEqual(before.body);
  });

  it("erro no formato http-errors segue 413 com corpo {statusCode, message}, não vira 500", async () => {
    const res = await request(filtered.getHttpServer()).get("/api/eco/http-errors");

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ statusCode: 413, message: "request entity too large" });
  });

  it("JSON acima do limite segue 413, não vira 500", async () => {
    const res = await request(filtered.getHttpServer()).post("/api/eco").set("content-type", "application/json").send(JSON.stringify({ texto: "x".repeat(120_000) }));

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ statusCode: 413, message: "request entity too large" });
  });
});
