import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { isApiPath } from "../web/spa.js";
import { pathWithoutQuery, routeOf } from "./request-route.js";
import { newRequestId } from "./request-id.js";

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
    const urlPath = pathWithoutQuery(req.originalUrl ?? req.url);
    if (!isApiPath(urlPath)) return next();

    const id = newRequestId();
    res.locals.requestId = id;
    const startedAt = process.hrtime.bigint();
    res.once("finish", () => {
      if (urlPath === "/api/health" && res.statusCode < 400) return;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const line = `${req.method} ${routeOf(req)} ${res.statusCode} ${durationMs.toFixed(1)}ms id=${id}`;
      if (res.statusCode >= 500) logger.error(line);
      else if (res.statusCode >= 400) logger.warn(line);
      else logger.log(line);
    });
    next();
  };
}
