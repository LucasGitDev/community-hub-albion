import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from "@nestjs/common";
import type { Request, Response } from "express";
import { newRequestId } from "./request-id.js";

/**
 * Rota sem query string: é o único trecho da URL que vai para o log. Usa o template da rota casada
 * (`/api/admin/members/:id`, sem o valor). Template com coringa (o 404 do Nest casa `/api*path`) não serve: cai no path.
 */
export function rotaDe(req: Request): string {
  const template = req.route?.path;
  if (typeof template !== "string" || template.includes("*")) return semQueryUrl(req.originalUrl ?? req.url);
  return `${req.baseUrl ?? ""}${template}`;
}

/**
 * Filtro global: captura TODA exceção não tratada e devolve a resposta HTTP correta.
 *
 * - `HttpException` conhecida: status, corpo e mensagem continuam exatamente os de hoje (o painel lê `message`).
 *   4xx vira warn em linha concisa; 5xx vira error com stack.
 * - Erro inesperado: 500 com mensagem genérica e um identificador. O mesmo identificador vai no log
 *   (rota, status, causa e stack), para quem recebeu o erro achar a linha. Nada de detalhe interno no corpo.
 * - Contexto que não é HTTP (ex.: interação do Discord via Necord) não tem response: o filtro não escreve
 *   nada nele e devolve a exceção a quem chamou.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger("Exceptions");

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== "http") {
      this.logger.error(`${host.getType()} | ${describeError(exception)} | id=${newRequestId()}`, stackOf(exception));
      throw exception;
    }

    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const id = (res.locals.requestId as string | undefined) ?? newRequestId();
    const rota = rotaDe(req);
    const where = `${req.method} ${rota} -> ${status} | id=${id}`;

    if (!isHttp) {
      const cause = exception instanceof Error && exception.cause !== undefined ? ` | cause: ${describeCause(exception.cause)}` : "";
      this.logger.error(`${where}${cause}`, stackOf(exception));
    } else if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(`${where} | ${semQuery(exception.message)}`, stackOf(exception));
    } else {
      this.logger.warn(`${where} | ${semQuery(exception.message)}`);
    }

    if (res.headersSent) return;
    const body = isHttp ? corpoDeHttp(exception.getResponse(), status) : { statusCode: status, message: `Erro interno do servidor. Identificador: ${id}` };
    res.status(status).json(body);
  }
}

function semQueryUrl(url: string): string {
  return url.split("?")[0] ?? url;
}

/** Mensagem de exceção pode repetir a URL com query (ex.: "Cannot GET /x?code=..."): a query sai da mensagem. */
function semQuery(message: string): string {
  return message.replace(/\?\S+/g, "");
}

/** Mesmo corpo que o Nest devolveria sem o filtro: objeto passa como está; texto vira { statusCode, message }. */
function corpoDeHttp(response: string | object, status: number): object {
  return typeof response === "object" && response !== null ? response : { statusCode: status, message: response };
}

function describeError(exception: unknown): string {
  return exception instanceof Error ? exception.message : String(exception);
}

function stackOf(exception: unknown): string | undefined {
  return exception instanceof Error ? exception.stack : String(exception);
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  return typeof cause === "object" ? JSON.stringify(cause) : String(cause);
}
