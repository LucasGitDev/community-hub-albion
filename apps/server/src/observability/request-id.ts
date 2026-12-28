import { randomBytes } from "node:crypto";

/**
 * Identificador curto de uma falha ou requisição. Sempre gerado no servidor: header vindo do cliente
 * (ex.: X-Request-Id) não entra, senão quem chama escolhe o que aparece no log.
 */
export function newRequestId(): string {
  return randomBytes(4).toString("hex");
}
