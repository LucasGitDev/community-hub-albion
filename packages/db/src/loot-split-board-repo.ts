import {
  summarizeLootSplit,
  type LootSplitBoardItemDto,
  type LootSplitBoardSituation,
  type PendingSettlementDto,
} from "@albion-hub/shared";
import { and, desc, eq, gte, isNotNull, isNull, lt, not, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import { memberNick } from "./member-nick.js";
import { loadLootSplits } from "./loot-split-repo.js";
import { events, ledgerEntries, lootSplits, users, withdrawals } from "./schema.js";

/**
 * Página de levas (TASK-103, parte 1). Só leitura: nenhuma função daqui escreve.
 *
 * **Escopo.** `ownerUserId` presente limita a consulta aos eventos desse dono, **dentro do SQL**: o filtro
 * de evento ou de pessoa nunca é aplicado antes da visibilidade. `undefined` = staff e admin, tudo.
 *
 * **Quem recebeu.** A pessoa aparece em toda leva em que recebeu crédito (`split_payout` ou `split_fee` do
 * caller), mesmo estornada: é o histórico dela. É a mesma origem de `recipientsOf`, que a aba Acerto usa.
 *
 * **Número da leva.** Posição entre as levas confirmadas do evento, por `(created_at, id)`: a mesma ordem
 * de `listEventLootSplits` e a mesma contagem `i + 1` da aba Acerto.
 */

export interface LootSplitBoardScope {
  ownerUserId?: string;
}

export interface ListConfirmedLootSplitsInput {
  scope: LootSplitBoardScope;
  eventId?: string;
  userId?: string;
  /** `from` inclusivo, `until` exclusivo: as bordas que `guildLedgerPeriod` devolve. */
  from?: Date;
  until?: Date;
  situation: LootSplitBoardSituation;
  cursor?: { createdAt: Date; id: string } | null;
  limit: number;
}

export interface LootSplitBoardPage {
  splits: LootSplitBoardItemDto[];
  /** Cursor da próxima página; null quando acabou. */
  nextCursor: { createdAt: Date; id: string } | null;
}

export interface ListPendingSettlementsInput {
  scope: LootSplitBoardScope;
  eventId?: string;
  from?: Date;
  until?: Date;
}

const confirmers = alias(users, "confirmer");
const reversers = alias(users, "reverser");

/** Pelo menos um pagamento no jogo desta leva foi desfeito (saque estornado). */
const hasUndonePayment = sql`exists (select 1 from ${withdrawals} where ${withdrawals.lootSplitId} = ${lootSplits.id} and ${withdrawals.reversedAt} is not null)`;

/** A pessoa recebeu crédito desta leva: participação ou taxa do caller, ainda que estornado. */
const receivedBy = (userId: string): SQL =>
  sql`exists (select 1 from ${ledgerEntries} where ${ledgerEntries.referenceType} = 'loot_split' and ${ledgerEntries.referenceId} = ${lootSplits.id}::text and ${ledgerEntries.userId} = ${userId} and ${ledgerEntries.kind} in ('split_payout', 'split_fee'))`;

/** Situação em um só balde: estornada ganha de pago desfeito, que ganha de confirmada. */
function situationWhere(situation: LootSplitBoardSituation): SQL | undefined {
  switch (situation) {
    case "all":
      return undefined;
    case "reversed":
      return isNotNull(lootSplits.reversedAt);
    case "paid_undone":
      return and(isNull(lootSplits.reversedAt), sql`${hasUndonePayment}`);
    case "confirmed":
      return and(isNull(lootSplits.reversedAt), not(sql`${hasUndonePayment}`));
    case "pending":
      return sql`false`;
  }
}

/**
 * Levas confirmadas, mais recente primeiro (data de confirmação, desempate por id), com keyset.
 *
 * O cursor compara com o `(confirmed_at, id)` da **própria linha do cursor**, lido no banco: o `Date` do
 * JavaScript guarda só milissegundo e o Postgres grava microssegundo, e comparar com o valor truncado
 * repetiria ou pularia levas do mesmo instante (mesmo cuidado de `beforeCursor` no extrato). A subconsulta
 * também passa pelo escopo, então um cursor de evento alheio não posiciona a página.
 *
 * Consultas fixas por página: a leitura das levas é `loadLootSplits`, o mesmo carregador da aba Acerto, e
 * não cresce com o número de levas.
 */
export async function listConfirmedLootSplits(db: Database, input: ListConfirmedLootSplitsInput): Promise<LootSplitBoardPage> {
  const owner = input.scope.ownerUserId;
  const visible = owner !== undefined ? eq(events.ownerUserId, owner) : undefined;
  // Alias escrito à mão: alias de tabela do drizzle não vira alias dentro de SQL cru.
  const numberOf = sql<number>`(select count(*)::int from ${lootSplits} sib where sib.event_id = ${lootSplits.eventId} and sib.status = 'confirmed' and (sib.created_at, sib.id) <= (${lootSplits.createdAt}, ${lootSplits.id}))`;
  const cursor = input.cursor;
  const cursorWhere = cursor
    ? sql`(${lootSplits.confirmedAt}, ${lootSplits.id}) < (select s.confirmed_at, s.id from ${lootSplits} s inner join ${events} e on e.id = s.event_id where s.id = ${cursor.id}${owner !== undefined ? sql` and e.owner_user_id = ${owner}` : sql``})`
    : undefined;

  const rows = await db
    .select({
      id: lootSplits.id,
      eventId: lootSplits.eventId,
      eventName: events.name,
      eventCode: events.code,
      number: numberOf,
      confirmedAt: lootSplits.confirmedAt,
      confirmedByNick: memberNick(confirmers),
      reversedAt: lootSplits.reversedAt,
      reversedByNick: memberNick(reversers),
      reversalReason: lootSplits.reversalReason,
    })
    .from(lootSplits)
    .innerJoin(events, eq(events.id, lootSplits.eventId))
    .leftJoin(confirmers, eq(confirmers.id, lootSplits.confirmedBy))
    .leftJoin(reversers, eq(reversers.id, lootSplits.reversedBy))
    .where(
      and(
        eq(lootSplits.status, "confirmed"),
        visible,
        input.eventId ? eq(lootSplits.eventId, input.eventId) : undefined,
        input.userId ? receivedBy(input.userId) : undefined,
        input.from ? gte(lootSplits.confirmedAt, input.from) : undefined,
        input.until ? lt(lootSplits.confirmedAt, input.until) : undefined,
        situationWhere(input.situation),
        cursorWhere,
      ),
    )
    .orderBy(desc(lootSplits.confirmedAt), desc(lootSplits.id))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const page = rows.slice(0, input.limit);
  if (page.length === 0) return { splits: [], nextCursor: null };

  const details = await loadLootSplits(db, page.map((row) => row.id));
  const splits = page.map((row): LootSplitBoardItemDto => {
    const detail = details.get(row.id)!;
    const summary = summarizeLootSplit(detail);
    return {
      id: row.id,
      eventId: row.eventId,
      eventName: row.eventName,
      eventCode: row.eventCode,
      number: row.number,
      confirmedAt: row.confirmedAt!.toISOString(),
      totalSilver: detail.totalSilver,
      confirmedByNick: row.confirmedByNick,
      paidInGame: summary.paidInGame,
      inWallet: summary.inWallet,
      paidUndoneCount: summary.paidUndoneCount,
      situation: summary.situation,
      reversal: row.reversedAt
        ? { byNick: row.reversedByNick, at: row.reversedAt.toISOString(), reason: row.reversalReason! }
        : null,
    };
  });
  const last = page.at(-1)!;
  return { splits, nextCursor: hasMore ? { createdAt: last.confirmedAt!, id: last.id } : null };
}

/**
 * A fila "a fechar": evento **finalizado** que não tem leva viva confirmada (confirmada e não estornada), ou
 * que tem rascunho não confirmado. Cancelado e arquivado ficam de fora, como na Central. Mais antigo
 * primeiro, pela finalização; desempate por id.
 *
 * Quem não tem data de confirmação entra pela data de finalização do evento, no mesmo filtro de período.
 */
export async function listPendingSettlements(db: Database, input: ListPendingSettlementsInput): Promise<PendingSettlementDto[]> {
  const owner = input.scope.ownerUserId;
  // Qualificado à mão: sem join, o drizzle escreve `"id"` solto, e dentro da subconsulta ele vira `loot_splits.id`.
  const eventId = sql.raw('"events"."id"');
  const liveConfirmed = sql`exists (select 1 from ${lootSplits} ls where ls.event_id = ${eventId} and ls.status = 'confirmed' and ls.reversed_at is null)`;
  const draftId = sql<string | null>`(select ld.id from ${lootSplits} ld where ld.event_id = ${eventId} and ld.status = 'draft' order by ld.created_at, ld.id limit 1)`;
  const rows = await db
    .select({ id: events.id, name: events.name, code: events.code, finishedAt: events.finishedAt, draftSplitId: draftId })
    .from(events)
    .where(
      and(
        eq(events.status, "finished"),
        owner !== undefined ? eq(events.ownerUserId, owner) : undefined,
        input.eventId ? eq(events.id, input.eventId) : undefined,
        input.from ? gte(events.finishedAt, input.from) : undefined,
        input.until ? lt(events.finishedAt, input.until) : undefined,
        sql`(not ${liveConfirmed} or ${draftId} is not null)`,
      ),
    )
    .orderBy(events.finishedAt, events.id);
  return rows.map((row) => ({
    eventId: row.id,
    eventName: row.name,
    eventCode: row.code,
    finishedAt: row.finishedAt!.toISOString(),
    kind: row.draftSplitId ? "draft" : "no_split",
    draftSplitId: row.draftSplitId,
  }));
}
