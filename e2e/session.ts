/**
 * Login de e2e sem Discord, compartilhado pelas specs que precisam de prata de verdade (carteira do
 * membro na TASK-031, fila da staff na TASK-032).
 *
 * **Discord ID único por arquivo, projeto, index e worker, sempre.** A prata é semeada no ledger, que é
 * append-only: uma conta reaproveitada soma lançamentos de outra spec e o saldo esperado quebra. Antes o id
 * vinha só do timestamp do worker, e specs com o mesmo index no mesmo worker viravam a mesma conta (TASK-093).
 * Agora o id é montado a partir do arquivo, do projeto e do index no mapa deste processo, e fica estável
 * quando o mesmo arquivo pede o mesmo index de novo no mesmo worker.
 */

import { expect, test, type Page } from "@playwright/test";

import { ORIGIN } from "./origin";

/** Origem do e2e (TASK-046): ponto único, as specs importam daqui. */
export { ORIGIN };

export interface LedgerSeed {
  /** Valor inteiro em string (Q20): positivo credita, negativo debita. */
  amount: string;
  /** Moeda do lançamento (F6-1); prata quando omitida. */
  currency?: "silver" | "buffunfa";
  kind?: "split_payout" | "split_fee" | "withdrawal" | "adjustment";
  memo?: string;
}

/** Contas por processo de worker. Um contador por worker, junto com o id do worker, garante unicidade. */
const MAX_ACCOUNTS_PER_WORKER = 1000;
const accounts = new Map<string, string>();
let nextAccount = 0;

/**
 * Id do Discord para o index dado, único por arquivo de spec, projeto, index e worker. Formato: "7" +
 * timestamp (13 dígitos) + worker (2 dígitos) + contador (3 dígitos) = 19 dígitos, só números (Discord ID
 * tem 17 a 20). Chamar de novo com o mesmo index no mesmo arquivo e projeto devolve o mesmo id.
 */
export const discordId = (index: string): string => {
  const info = test.info();
  const key = `${info.file}|${info.project.name}|${index}`;
  const known = accounts.get(key);
  if (known) return known;
  if (info.workerIndex > 99) throw new Error(`e2e: worker ${info.workerIndex} passa do limite de 99 para montar Discord ID.`);
  if (nextAccount >= MAX_ACCOUNTS_PER_WORKER) {
    throw new Error(`e2e: o worker ${info.workerIndex} passou de ${MAX_ACCOUNTS_PER_WORKER} contas (último: ${info.file}). Divida a spec ou reduza logins.`);
  }
  const id = `7${String(Date.now())}${String(info.workerIndex).padStart(2, "0")}${String(nextAccount).padStart(3, "0")}`;
  nextAccount += 1;
  accounts.set(key, id);
  return id;
};

export interface LoginOptions {
  /** Mesmos papéis de `ROLES` no shared; repetidos aqui porque o e2e compila fora dos workspaces. */
  roles?: ("member" | "caller" | "staff" | "admin")[];
  ledger?: LedgerSeed[];
  /** Semeia o usuário já com nick aprovado, sem passar pela fila da staff. */
  gameNick?: string;
  /** Marca a conta como fora do servidor do Discord (TASK-049), para ver o selo sem bot ligado. */
  leftGuild?: boolean;
}

/** Entra como um usuário novo e devolve o Discord ID usado, para quem precisar voltar a ele. */
export async function login(page: Page, index: string, username: string, options: LoginOptions = {}): Promise<string> {
  const id = discordId(index);
  const { roles = [], ledger = [], gameNick, leftGuild } = options;
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: id, username, roles, ...(ledger.length ? { ledger } : {}), ...(gameNick ? { gameNick } : {}), ...(leftGuild ? { leftGuild } : {}) },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
  return id;
}

/** Screenshot de página inteira anexada ao relatório (revisada pelo agent, DoD#4). */
export async function snap(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: "image/png" });
}
