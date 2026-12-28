import type { Request } from "express";

/** Caminho da URL sem query string. */
export function pathWithoutQuery(url: string): string {
  return url.split("?")[0] ?? url;
}

/**
 * Rota para log: o template casado pelo Nest, sem o valor dos parâmetros (`/api/admin/members/:id`).
 * Template com coringa (o 404 do Nest casa `/api*path`) não serve: cai no path sem query.
 */
export function routeOf(req: Request): string {
  const template = req.route?.path;
  if (typeof template !== "string" || template.includes("*")) return pathWithoutQuery(req.originalUrl ?? req.url);
  return `${req.baseUrl ?? ""}${template}`;
}
