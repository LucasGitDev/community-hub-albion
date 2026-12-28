import { BadRequestException, Controller, Get, Inject, Query, Res } from "@nestjs/common";
import { listConfirmedLootSplits, listPendingSettlements, type DbHandle, type LootSplitBoardScope } from "@albion-hub/db";
import {
  canSettleAnyEvent,
  confirmedAppliesTo,
  encodeLootSplitBoardCursor,
  guildLedgerPeriod,
  parseLootSplitBoardQuery,
  pendingAppliesTo,
  type LootSplitBoardPageDto,
  type PendingSettlementsDto,
} from "@albion-hub/shared";
import type { Response } from "express";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { DB_HANDLE } from "../db/db.module.js";

type Auth = AuthorizedRequest["auth"];

/**
 * Filtros de uma requisição da página de levas. Caller vê só os próprios eventos, e o escopo entra na
 * consulta (`LootSplitBoardScope`), nunca depois dela. Staff e admin (`canSettleAnyEvent`) veem tudo.
 */
function readScope(auth: Auth, rawQuery: Record<string, unknown>) {
  const parsed = parseLootSplitBoardQuery(rawQuery);
  if (!parsed.ok) throw new BadRequestException(parsed.error);
  const { query } = parsed;
  const period = guildLedgerPeriod(query);
  const scope: LootSplitBoardScope = canSettleAnyEvent(auth.ability) ? {} : { ownerUserId: auth.user.id };
  return { query, period, scope };
}

/**
 * Página de levas (TASK-103, parte 1): o que falta fechar e o histórico de todas as levas confirmadas.
 * Só leitura. Membro recebe 403 pelo `read LootSplit`, que nem caller nem membro têm para outros eventos.
 * Filtro desconhecido, repetido ou inválido é 400, antes de qualquer consulta.
 *
 * Dois caminhos, com a mesma regra de filtro: a situação `pending` só responde na fila, e a pessoa só
 * responde nas levas (quem está na fila não recebeu nada). O que não se aplica vem vazio, não erro.
 */
@Controller("loot-splits")
export class LootSplitBoardController {
  constructor(@Inject(DB_HANDLE) private readonly handle: DbHandle) {}

  /** Levas confirmadas, mais recente primeiro, com cursor. */
  @Get()
  @Authorize("read", "LootSplit")
  async list(@Query() query: Record<string, unknown>, @CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response): Promise<LootSplitBoardPageDto> {
    const { query: q, period, scope } = readScope(auth, query);
    res.setHeader("Cache-Control", "no-store");
    if (!confirmedAppliesTo(q)) return { splits: [], nextCursor: null };
    const page = await listConfirmedLootSplits(this.handle.db, {
      scope,
      eventId: q.eventId,
      userId: q.userId,
      from: period.from,
      until: period.until,
      situation: q.situation,
      cursor: q.cursor ?? null,
      limit: q.limit,
    });
    return {
      splits: page.splits,
      nextCursor: page.nextCursor ? encodeLootSplitBoardCursor(page.nextCursor) : null,
    };
  }

  /** Fila "a fechar": evento finalizado sem leva viva confirmada, ou com rascunho. Não tem cursor. */
  @Get("pending")
  @Authorize("read", "LootSplit")
  async pending(@Query() query: Record<string, unknown>, @CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response): Promise<PendingSettlementsDto> {
    const { query: q, period, scope } = readScope(auth, query);
    res.setHeader("Cache-Control", "no-store");
    if (!pendingAppliesTo(q)) return { pending: [] };
    return {
      pending: await listPendingSettlements(this.handle.db, { scope, eventId: q.eventId, from: period.from, until: period.until }),
    };
  }
}
