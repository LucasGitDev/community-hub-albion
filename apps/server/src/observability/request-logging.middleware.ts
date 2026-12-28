import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { isApiPath } from "../web/spa.js";
import { rotaDe } from "./all-exceptions.filter.js";
import { newRequestId } from "./request-id.js";

/** Caminho sem query string, para decidir se a requisição é da API. */
const caminhoDe = (req: Request): string => (req.originalUrl ?? req.url).split("?")[0] ?? "";

/**
 * Uma linha por requisição da API: método, rota (sem query), status, duração e identificador. Nada de
 * cookie, header, corpo, token ou query, porque o log não os recebe. O identificador é gerado aqui, no
 * servidor, e fica em res.locals.requestId: é o mesmo que o filtro de erro põe na resposta 500.
 *
 * Fora do log: estáticos e SPA (não são API) e /api/health quando responde OK (probe a cada ~15s).
 */
export function requestLogging() {
  const logger = new Logger("Request");
  return (req: Request, res: Response, next: NextFunction): void => {
    const caminho = caminhoDe(req);
    if (!isApiPath(caminho)) return next();

    const id = newRequestId();
    res.locals.requestId = id;
    const start = process.hrtime.bigint();
    res.once("finish", () => {
      if (caminho === "/api/health" && res.statusCode < 400) return;
      const duracaoMs = Number(process.hrtime.bigint() - start) / 1e6;
      const linha = `${req.method} ${rotaDe(req)} ${res.statusCode} ${duracaoMs.toFixed(1)}ms id=${id}`;
      if (res.statusCode >= 500) logger.error(linha);
      else if (res.statusCode >= 400) logger.warn(linha);
      else logger.log(linha);
    });
    next();
  };
}
