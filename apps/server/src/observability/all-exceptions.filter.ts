import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter as NestExceptionFilter } from "@nestjs/core";
import type { Request, Response } from "express";
import { inspect } from "node:util";
import { routeOf } from "./request-route.js";
import { newRequestId } from "./request-id.js";

/** Mesma checagem do Nest para erros do pacote http-errors (body-parser, express): o status vem do erro. */
const isHttpError = (exception: unknown) => NestExceptionFilter.prototype.isHttpError.call(undefined, exception);

/**
 * Filtro global: captura toda exceção não tratada e devolve a resposta HTTP correta.
 *
 * - `HttpException`, e erro no formato http-errors: status e corpo iguais aos que o Nest devolveria sem o
 *   filtro (o painel lê `message`). 4xx vira warn em linha concisa, sem stack; 5xx vira error com stack.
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

    const id = (res.locals.requestId as string | undefined) ?? newRequestId();
    const { status, body } = responseFor(exception, id);
    const where = `${req.method} ${routeOf(req)} -> ${status} | id=${id}`;

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR && !(exception instanceof HttpException) && !isHttpError(exception)) {
      // Erro inesperado: a mensagem fica na stack, a linha traz só a causa.
      this.logger.error(`${where}${describeCauseOf(exception)}`, stackOf(exception));
    } else if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(`${where} | ${stripQuery(describeError(exception))}`, stackOf(exception));
    } else {
      this.logger.warn(`${where} | ${stripQuery(describeError(exception))}`);
    }

    if (res.headersSent) return;
    res.status(status).json(body);
  }
}

/** Status e corpo: os mesmos que o Nest daria sem o filtro, exceto o erro inesperado, que vira 500 genérico. */
function responseFor(exception: unknown, id: string): { status: number; body: object } {
  if (exception instanceof HttpException) {
    return { status: exception.getStatus(), body: httpBody(exception) };
  }
  if (isHttpError(exception)) {
    const error = exception as { statusCode: number; message: string };
    return { status: error.statusCode, body: { statusCode: error.statusCode, message: error.message } };
  }
  return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: `Erro interno do servidor. Identificador: ${id}` } };
}

/** Mesmo corpo do Nest: objeto passa como está; texto vira { statusCode, message } (com errorCode, se houver). */
function httpBody(exception: HttpException): object {
  const response = exception.getResponse();
  if (typeof response === "object" && response !== null) return response;
  return {
    statusCode: exception.getStatus(),
    message: response,
    ...(exception.errorCode !== undefined && { errorCode: exception.errorCode }),
  };
}

/** Mensagem pode repetir a URL com query (ex.: "Cannot GET /x?code=..."): a query sai do log. */
function stripQuery(message: string): string {
  return message.replace(/\?\S+/g, "");
}

function describeError(exception: unknown): string {
  return exception instanceof Error ? exception.message : String(exception);
}

function stackOf(exception: unknown): string | undefined {
  return exception instanceof Error ? exception.stack : String(exception);
}

function describeCauseOf(exception: unknown): string {
  if (!(exception instanceof Error) || exception.cause === undefined) return "";
  return ` | cause: ${describeCause(exception.cause)}`;
}

/**
 * Causa em texto para o log. `inspect` com profundidade limitada: aceita objeto circular e BigInt, que
 * JSON.stringify lança. Um erro de log nunca pode derrubar a resposta.
 */
function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  if (typeof cause === "string") return cause;
  return inspect(cause, { depth: 3, breakLength: Infinity });
}
