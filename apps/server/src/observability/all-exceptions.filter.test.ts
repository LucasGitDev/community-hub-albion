import { type ArgumentsHost, BadRequestException, HttpException, HttpStatus, Logger, NotFoundException } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";

type ResMock = { headersSent: boolean; locals: Record<string, unknown>; status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> };

function makeHost(method = "POST", url = "/api/battles/import", type = "http") {
  const res: ResMock = { headersSent: false, locals: {}, status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const req = { method, url, originalUrl: url, path: url.split("?")[0] };
  const switchToHttp = vi.fn(() => ({ getResponse: () => res, getRequest: () => req }));
  const host = { getType: () => type, switchToHttp } as unknown as ArgumentsHost;
  return { host, res, req, switchToHttp };
}

describe("AllExceptionsFilter", () => {
  afterEach(() => vi.restoreAllMocks());

  it("preserva status e corpo de uma HttpException (4xx) e loga em warn, sem stack", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();

    new AllExceptionsFilter().catch(new BadRequestException("link inválido"), host);

    expect(res.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(res.json).toHaveBeenCalledWith({ message: "link inválido", error: "Bad Request", statusCode: 400 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/^POST \/api\/battles\/import -> 400 \| id=[0-9a-f]{8} \| link inválido$/);
    expect(error).not.toHaveBeenCalled();
  });

  it("HttpException 5xx conhecida mantém o corpo original e loga em error com stack", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost("POST", "/api/maintenance/cleanup");

    new AllExceptionsFilter().catch(new HttpException("Limpeza indisponível.", HttpStatus.SERVICE_UNAVAILABLE), host);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 503, message: "Limpeza indisponível." });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toMatch(/^POST \/api\/maintenance\/cleanup -> 503 \| id=/);
  });

  it("loga a causa real (cause) de um erro desconhecido em error com stack e responde 500", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();
    const boom = new Error("falha ao mapear gameinfo", { cause: new Error("ECONNRESET") });

    new AllExceptionsFilter().catch(boom, host);

    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(error).toHaveBeenCalledTimes(1);
    const [msg, stack] = error.mock.calls[0];
    expect(String(msg)).toContain("-> 500");
    expect(String(msg)).toContain("cause: Error: ECONNRESET");
    expect(String(stack)).toContain("falha ao mapear gameinfo");
  });

  it("500 genérico: corpo em PT-BR com o mesmo identificador do log, sem detalhe interno", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();

    new AllExceptionsFilter().catch(new Error("senha do banco: hunter2"), host);

    const body = res.json.mock.calls[0][0] as { statusCode: number; message: string };
    expect(body.statusCode).toBe(500);
    expect(body.message).toMatch(/^Erro interno do servidor\. Identificador: [0-9a-f]{8}$/);
    expect(JSON.stringify(body)).not.toContain("hunter2");
    const id = body.message.slice(-8);
    expect(String(error.mock.calls[0][0])).toContain(`id=${id}`);
  });

  it("usa o identificador que o middleware de requisição já pôs em res.locals", () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();
    res.locals.requestId = "abcd1234";

    new AllExceptionsFilter().catch(new Error("x"), host);

    expect(res.json).toHaveBeenCalledWith({ statusCode: 500, message: "Erro interno do servidor. Identificador: abcd1234" });
  });

  it("exceção que não é Error vira 500 e usa String(exception) como stack", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();

    new AllExceptionsFilter().catch("boom string", host);

    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const [, stack] = error.mock.calls[0];
    expect(String(stack)).toBe("boom string");
  });

  it("descreve causa não-Error: objeto vira texto legível (inspect), texto cru segue cru", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host } = makeHost();

    new AllExceptionsFilter().catch(new Error("x", { cause: { code: "E_DB", detail: 42 } }), host);
    expect(String(error.mock.calls[0][0])).toContain("cause: { code: 'E_DB', detail: 42 }");

    new AllExceptionsFilter().catch(new Error("y", { cause: "texto cru" }), host);
    expect(String(error.mock.calls[1][0])).toContain("cause: texto cru");
  });

  it("causa circular ou BigInt não faz o filtro lançar: o erro original continua sendo respondido", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();
    const circular: Record<string, unknown> = { code: "E_LOOP" };
    circular.self = circular;

    expect(() => new AllExceptionsFilter().catch(new Error("a", { cause: circular }), host)).not.toThrow();
    expect(() => new AllExceptionsFilter().catch(new Error("b", { cause: { n: 10n } }), host)).not.toThrow();

    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(String(error.mock.calls[0][0])).toContain("[Circular *1]");
    expect(String(error.mock.calls[1][0])).toContain("cause: { n: 10n }");
  });

  it("erro no formato http-errors (isHttpError do Nest): status e corpo do Nest, log em warn sem stack", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost("POST", "/api/eco");
    const payload = Object.assign(new Error("request entity too large"), { status: 413, statusCode: 413, expose: true, type: "entity.too.large" });

    new AllExceptionsFilter().catch(payload, host);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 413, message: "request entity too large" });
    expect(String(warn.mock.calls[0][0])).toMatch(/^POST \/api\/eco -> 413 \| id=[0-9a-f]{8} \| request entity too large$/);
    expect(error).not.toHaveBeenCalled();
  });

  it("http-errors 5xx vai para error com stack e mantém o status", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res } = makeHost();
    const payload = Object.assign(new Error("gateway caiu"), { status: 502, statusCode: 502, expose: false });

    new AllExceptionsFilter().catch(payload, host);

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 502, message: "gateway caiu" });
    expect(String(error.mock.calls[0][0])).toMatch(/^POST \/api\/battles\/import -> 502 \| id=/);
  });

  it("log nunca leva query string: a rota é o path, e a URL repetida na mensagem do 404 é trocada pela rota", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { host } = makeHost("GET", "/api/auth/discord/callback?code=SEGREDO-OAUTH&state=ESTADO-OAUTH");

    new AllExceptionsFilter().catch(new NotFoundException("Cannot GET /api/auth/discord/callback?code=SEGREDO-OAUTH&state=ESTADO-OAUTH"), host);

    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("GET /api/auth/discord/callback -> 404");
    expect(line).not.toContain("SEGREDO-OAUTH");
    expect(line).not.toContain("ESTADO-OAUTH");
    expect(line).not.toContain("?");
  });

  it("rota com coringa do Nest (404 de rota inexistente) cai no path, não no template /api*path", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { host, req } = makeHost("GET", "/api/nao-existe");
    Object.assign(req, { route: { path: "/api*path" }, baseUrl: "" });

    new AllExceptionsFilter().catch(new NotFoundException("Cannot GET /api/nao-existe"), host);

    expect(String(warn.mock.calls[0][0])).toMatch(/^GET \/api\/nao-existe -> 404 \| id=/);
  });

  it("usa o template da rota quando o Nest a casou (rota com parâmetro, sem valor do parâmetro)", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { host, req } = makeHost("GET", "/api/admin/members/123456789012345678");
    Object.assign(req, { route: { path: "/api/admin/members/:id" }, baseUrl: "" });

    new AllExceptionsFilter().catch(new BadRequestException("x"), host);

    expect(String(warn.mock.calls[0][0])).toMatch(/^GET \/api\/admin\/members\/:id -> 400/);
  });

  it("contexto que não é HTTP (interação do Discord): não toca em response e devolve a exceção", () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, res, switchToHttp } = makeHost("POST", "/x", "necord");
    const original = new Error("interação falhou");

    expect(() => new AllExceptionsFilter().catch(original, host)).toThrow(original);

    expect(switchToHttp).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("não reescreve a resposta quando headers já foram enviados", () => {
    const { host, res } = makeHost();
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    res.headersSent = true;

    new AllExceptionsFilter().catch(new HttpException("tarde demais", 500), host);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});
