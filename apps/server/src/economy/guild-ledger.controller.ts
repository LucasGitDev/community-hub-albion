import { BadRequestException, Controller, ForbiddenException, Get, Inject, Logger, Query, Res } from "@nestjs/common";
import { listGuildLedger, streamGuildLedger, type DbHandle, type GuildLedgerFilters, type GuildLedgerRow } from "@albion-hub/db";
import {
  canReadAnyWallet,
  encodeGuildLedgerCursor,
  GUILD_LEDGER_PAGE_MAX,
  guildLedgerPeriod,
  parseGuildLedgerQuery,
  type GuildLedgerEntryDto,
  type GuildLedgerPageDto,
  type GuildLedgerQuery,
} from "@albion-hub/shared";
import type { Response } from "express";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { DB_HANDLE } from "../db/db.module.js";
import { guildLedgerCsvFilename, guildLedgerCsvLine, guildLedgerCsvPreamble } from "./guild-ledger-csv.js";

type Auth = AuthorizedRequest["auth"];

/** Linha do repositório para o contrato da API: prata como string (Q20), datas em ISO. */
export const toGuildLedgerEntryDto = (row: GuildLedgerRow): GuildLedgerEntryDto => ({
  id: row.id,
  person: row.person,
  amount: row.amount.toString(),
  currency: row.currency,
  kind: row.kind,
  referenceType: row.referenceType,
  referenceId: row.referenceId,
  event: row.event,
  reversalOf: row.reversalOf,
  reversedBy: row.reversedBy,
  memo: row.memo,
  author: row.author,
  createdAt: row.createdAt.toISOString(),
});

/**
 * Filtros e página de uma requisição do extrato geral. A ordem importa: quem não enxerga carteira alheia
 * recebe 403 antes de qualquer validação de query, então a resposta não ensina nada a um membro.
 */
function readScope(auth: Auth, rawQuery: Record<string, unknown>): { query: GuildLedgerQuery; filters: GuildLedgerFilters } {
  if (!canReadAnyWallet(auth.ability)) throw new ForbiddenException("Você não tem permissão para esta ação.");
  const parsed = parseGuildLedgerQuery(rawQuery);
  if (!parsed.ok) throw new BadRequestException(parsed.error);
  const period = guildLedgerPeriod(parsed.query);
  const { query } = parsed;
  return {
    query,
    filters: { userId: query.userId, kind: query.kind, currency: query.currency, from: period.from, until: period.until, eventId: query.eventId, entryId: query.entryId },
  };
}

/** Prazo (ms) sem avanço de envio do CSV antes de cortar o cliente que parou de ler. Injetado: 60s em produção. */
export const GUILD_LEDGER_DRAIN_TIMEOUT_MS = Symbol("GUILD_LEDGER_DRAIN_TIMEOUT_MS");

/**
 * Espera o `drain` do socket, ou o fechamento dele. Cliente que para de ler sem fechar a conexão não pode
 * prender a consulta: sem avanço de envio por `timeoutMs`, o socket é cortado. O timer sai em todos os caminhos.
 */
function waitDrain(res: Response, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      res.off("drain", done);
      res.off("close", done);
      resolve();
    };
    const timer = setTimeout(() => {
      res.destroy();
      done();
    }, timeoutMs);
    res.once("drain", done);
    res.once("close", done);
  });
}

/**
 * Extrato geral da guilda (TASK-099): todos os lançamentos, de todas as pessoas, com os mesmos filtros nas
 * duas rotas. Leitura e nada mais: nenhum caminho de escrita no ledger passa por aqui.
 *
 * **Permissão.** `@Authorize("read", "Wallet")` sozinho não basta: membro e caller têm `read Wallet` para a
 * própria carteira, e o decorator só checa o tipo. Por isso o handler pergunta `canReadAnyWallet`, que
 * exige a regra sem condição de dono (staff e admin). Membro e caller recebem 403 nas duas rotas.
 */
@Controller("admin")
export class GuildLedgerController {
  private readonly logger = new Logger(GuildLedgerController.name);

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(GUILD_LEDGER_DRAIN_TIMEOUT_MS) private readonly drainTimeoutMs: number,
  ) {}

  @Get("ledger")
  @Authorize("read", "Wallet")
  async list(@Query() query: Record<string, unknown>, @CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response): Promise<GuildLedgerPageDto> {
    const scope = readScope(auth, query);
    const page = await listGuildLedger(this.handle.db, scope.filters, { limit: scope.query.limit, cursor: scope.query.cursor ?? null });
    res.setHeader("Cache-Control", "no-store");
    return {
      entries: page.entries.map(toGuildLedgerEntryDto),
      nextCursor: page.nextCursor ? encodeGuildLedgerCursor(page.nextCursor) : null,
    };
  }

  /**
   * O mesmo extrato em CSV, em lotes de 200 pelo cursor e enviado aos poucos (respeita `drain`). Se o envio
   * falhar no meio, a conexão é cortada: o download falha em vez de parecer completo.
   */
  @Get("ledger.csv")
  @Authorize("read", "Wallet")
  async csv(@Query() query: Record<string, unknown>, @CurrentAuth() auth: Auth, @Res() res: Response): Promise<void> {
    const scope = readScope(auth, query);
    // O CSV traz o filtro inteiro: paginação não se aplica, e ignorar em silêncio seria o erro que a query recusa.
    if (query.cursor !== undefined || query.limit !== undefined) throw new BadRequestException("O CSV traz o filtro inteiro: cursor e limite não se aplicam.");
    const batches = streamGuildLedger(this.handle.db, scope.filters, GUILD_LEDGER_PAGE_MAX);
    // A primeira página sai antes do cabeçalho HTTP: erro de banco nessa hora ainda vira 500 limpo.
    let next = await batches.next();

    res.status(200);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${guildLedgerCsvFilename(scope.query)}"`);
    res.setHeader("Cache-Control", "no-store");
    res.write(guildLedgerCsvPreamble());
    try {
      while (!next.done && !res.destroyed) {
        const chunk = next.value.map((row) => guildLedgerCsvLine(toGuildLedgerEntryDto(row))).join("");
        if (!res.write(chunk) && !res.destroyed) await waitDrain(res, this.drainTimeoutMs);
        if (res.destroyed) break;
        next = await batches.next();
      }
      if (!res.destroyed) res.end();
    } catch (error) {
      this.logger.error(`CSV do extrato da guilda interrompido: ${error instanceof Error ? error.message : String(error)}`);
      res.destroy();
    } finally {
      // Cliente saiu ou erro: encerra o gerador aqui, para a próxima página nem ser consultada.
      await batches.return(undefined);
    }
  }
}
