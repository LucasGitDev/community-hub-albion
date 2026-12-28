import { summarizeLootSplit, type EventFee, type LootSplitBoardSituation } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyEventTransition,
  confirmLootSplit,
  createDb,
  createEvent,
  createLootSplit,
  getEvent,
  getLootSplit,
  joinEventRole,
  listConfirmedLootSplits,
  listEventRoles,
  listPendingSettlements,
  openVoiceSession,
  reverseLootSplit,
  reversePaidInGame,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da página de levas não podem ser pulados");

const NO_FEE = { type: "percent", value: 0n } as const;
const T = (iso: string) => new Date(iso);

/**
 * Página de levas (TASK-103, parte 1) no Postgres real. Cobre o que a fila e as levas confirmadas
 * prometem: quem vê o quê (dono do evento e staff), os filtros, o cursor estável com datas iguais e com
 * microssegundo, a situação de cada leva, e os números iguais aos da aba Acerto.
 */
describe.skipIf(!baseUrl)("página de levas (TASK-103, Postgres real)", () => {
  let handle: DbHandle;
  let templateId: string;
  let seq = 0;

  const nextUser = async () => {
    const discordId = `7400000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `board${seq}` });
    return { id: user.id, discordId };
  };

  /** Evento levado a `finished`, com a presença de cada pessoa das 20h às 22h no canal. */
  async function finishedEvent(owner: string, finishedAt: Date, people: { id: string; discordId: string }[]) {
    const created = await createEvent(handle.db, { templateId, name: `Levas ${++seq}`, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    expect((await applyEventTransition(handle.db, id, "open")).ok).toBe(true);
    const [slot] = await handle.db.select().from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.eventId, id));
    for (const person of people) {
      const joined = await joinEventRole(handle.db, { eventId: id, userId: person.id, slotId: slot!.id });
      if (!joined.ok) throw new Error(joined.reason);
    }
    expect((await applyEventTransition(handle.db, id, "running")).ok).toBe(true);
    const channel = `ch-board-${id}`;
    await setEventVoiceChannelId(handle.db, id, channel);
    const start = new Date(finishedAt.getTime() - 2 * 3_600_000);
    await handle.db.update(schema.events).set({ startedAt: start, finishedAt: null }).where(eq(schema.events.id, id));
    for (const person of people) {
      const session = await openVoiceSession(handle.db, { discordUserId: person.discordId, channelId: channel, at: start });
      await handle.db.update(schema.voiceSessions).set({ endedAt: finishedAt }).where(eq(schema.voiceSessions.id, session.id));
    }
    expect((await applyEventTransition(handle.db, id, "finished", { at: finishedAt })).ok).toBe(true);
    return (await getEvent(handle.db, id))!;
  }

  /** Leva criada e confirmada; `paidUserIds` são as pessoas marcadas como pagas no jogo. */
  async function confirmedSplit(eventId: string, owner: string, total: bigint, at: Date, paidUserIds: string[] = [], fee: EventFee = NO_FEE) {
    const created = await createLootSplit(handle.db, { eventId, totalSilver: total, fee, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const split = created.split;
    const lineIds = split.lines.filter((l) => l.userId !== null && paidUserIds.includes(l.userId)).map((l) => l.id);
    const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner, at, paidInGame: { lineIds, markedBy: owner } });
    if (!confirmed.ok) throw new Error(confirmed.reason);
    return split.id;
  }

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_loot_split_board`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const tank = (await listEventRoles(handle.db)).find((r) => r.name === "Tank")!;
    const template = await saveEventTemplate(handle.db, {
      name: "Template das levas",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: tank.id, slots: 20, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!template.ok) throw new Error(template.reason);
    templateId = template.template.id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  describe("cenário compartilhado: dois donos, eventos em estados diferentes", () => {
    let ana: { id: string; discordId: string };
    let bia: { id: string; discordId: string };
    let tiago: { id: string; discordId: string };
    let owner: string; // caller A
    let other: string; // caller B
    let eventE1: string; // A: duas levas, a 1 com pago desfeito, a 2 estornada
    let leva1: string;
    let leva2: string;
    let eventE2: string; // A: leva única estornada volta à fila
    let leva3: string;
    let eventE3: string; // A: finalizado sem leva
    let eventE4: string; // A: finalizado com rascunho
    let draftE4: string;
    let eventE8: string; // A: leva viva confirmada, sem rascunho: não está na fila
    let leva4: string;
    let eventB: string; // B: finalizado com leva viva
    let eventBPending: string; // B: finalizado sem leva, só na fila dele
    let levaB: string;
    let eventCancelled: string;
    let eventArchived: string;

    beforeAll(async () => {
      ana = await nextUser();
      bia = await nextUser();
      tiago = await nextUser();
      owner = (await upsertUserByDiscordId(handle.db, { discordId: "7400000000000000A1", discordUsername: "dono-a" })).id;
      other = (await upsertUserByDiscordId(handle.db, { discordId: "7400000000000000B1", discordUsername: "dono-b" })).id;
      const trio = [ana, bia, tiago];

      eventE3 = (await finishedEvent(owner, T("2026-04-05T22:00:00Z"), [])).id;
      eventE4 = (await finishedEvent(owner, T("2026-04-06T22:00:00Z"), trio)).id;
      const draft = await createLootSplit(handle.db, { eventId: eventE4, totalSilver: 900n, fee: NO_FEE, createdBy: owner });
      if (!draft.ok) throw new Error(draft.reason);
      draftE4 = draft.split.id;

      eventE1 = (await finishedEvent(owner, T("2026-04-10T22:00:00Z"), trio)).id;
      leva1 = await confirmedSplit(eventE1, owner, 3000n, T("2026-04-10T23:00:00Z"), [ana.id, bia.id]);
      // Ana e Bia marcadas como pagas no jogo; o caller desfaz só a da Bia.
      const after1 = await getLootSplit(handle.db, leva1);
      const biaPayment = after1!.lines.find((l) => l.userId === bia.id)!.payment!;
      expect((await reversePaidInGame(handle.db, leva1, { withdrawalIds: [biaPayment.withdrawalId], reason: "engano", actorUserId: owner })).ok).toBe(true);
      // Com taxa de 10%: o dono entra na leva pela taxa, então o filtro por pessoa acha o caller aqui.
      leva2 = await confirmedSplit(eventE1, owner, 600n, T("2026-04-11T10:00:00Z"), [ana.id], { type: "percent", value: 1000n });
      expect((await reverseLootSplit(handle.db, leva2, { reason: "leva errada", actorUserId: owner })).ok).toBe(true);

      eventE2 = (await finishedEvent(owner, T("2026-04-12T22:00:00Z"), trio)).id;
      leva3 = await confirmedSplit(eventE2, owner, 300n, T("2026-04-12T23:00:00Z"));
      expect((await reverseLootSplit(handle.db, leva3, { reason: "sem prata", actorUserId: owner })).ok).toBe(true);

      eventE8 = (await finishedEvent(owner, T("2026-04-13T22:00:00Z"), trio)).id;
      leva4 = await confirmedSplit(eventE8, owner, 1200n, T("2026-04-13T23:00:00Z"), [tiago.id]);

      eventB = (await finishedEvent(other, T("2026-04-03T22:00:00Z"), trio)).id;
      levaB = await confirmedSplit(eventB, other, 90n, T("2026-04-14T09:00:00Z"));
      eventBPending = (await finishedEvent(other, T("2026-04-02T22:00:00Z"), [])).id;

      eventCancelled = await cancelledEvent(owner);
      eventArchived = await archivedEvent(owner);
    });

    async function cancelledEvent(ownerId: string) {
      const created = await createEvent(handle.db, { templateId, name: "Cancelado", description: null, startsAt: null, signupsCloseAt: null, ownerUserId: ownerId, createdBy: ownerId });
      if (!created.ok) throw new Error(created.reason);
      expect((await applyEventTransition(handle.db, created.event.id, "open")).ok).toBe(true);
      expect((await applyEventTransition(handle.db, created.event.id, "cancelled")).ok).toBe(true);
      return created.event.id;
    }

    async function archivedEvent(ownerId: string) {
      const id = (await finishedEvent(ownerId, T("2026-04-04T22:00:00Z"), [])).id;
      expect((await applyEventTransition(handle.db, id, "archived")).ok).toBe(true);
      return id;
    }

    /** O mesmo filtro, paginado até o fim, com o escopo de quem chama. */
    async function allConfirmed(scope: { ownerUserId?: string }, filters: { eventId?: string; userId?: string; from?: Date; until?: Date; situation?: LootSplitBoardSituation } = {}) {
      const out: string[] = [];
      let cursor: { createdAt: Date; id: string } | null = null;
      for (;;) {
        const page = await listConfirmedLootSplits(handle.db, { scope, ...filters, situation: filters.situation ?? "all", cursor, limit: 2 });
        out.push(...page.splits.map((s) => s.id));
        if (!page.nextCursor) return out;
        cursor = page.nextCursor;
      }
    }

    it("o dono vê só as próprias levas; a staff vê todas (AC5)", async () => {
      expect(await allConfirmed({ ownerUserId: owner })).toEqual([leva4, leva3, leva2, leva1]);
      expect(await allConfirmed({ ownerUserId: other })).toEqual([levaB]);
      expect(await allConfirmed({})).toEqual([levaB, leva4, leva3, leva2, leva1]);
    });

    it("filtro por evento de outro dono não revela nada, nem com a staff errada de escopo (AC5)", async () => {
      expect(await allConfirmed({ ownerUserId: owner }, { eventId: eventB })).toEqual([]);
      expect(await allConfirmed({ ownerUserId: owner }, { userId: ana.id, eventId: eventB })).toEqual([]);
      const pending = await listPendingSettlements(handle.db, { scope: { ownerUserId: owner }, eventId: eventB });
      expect(pending).toEqual([]);
      const pendingOfB = await listPendingSettlements(handle.db, { scope: { ownerUserId: owner }, eventId: eventBPending });
      expect(pendingOfB).toEqual([]);
    });

    it("filtro por pessoa mostra quem recebeu, inclusive a taxa do caller (AC4)", async () => {
      // Pessoa aparece em toda leva em que recebeu crédito, mesmo estornada: é o histórico dela.
      expect(await allConfirmed({ ownerUserId: owner }, { userId: bia.id })).toEqual([leva4, leva3, leva2, leva1]);
      expect(await allConfirmed({ ownerUserId: owner }, { userId: tiago.id })).toEqual([leva4, leva3, leva2, leva1]);
      // O caller recebe quando há taxa ou sobra: o oráculo é a própria taxa da leva, lida como a aba Acerto lê.
      const withOwnerCut: string[] = [];
      for (const id of [leva4, leva3, leva2, leva1]) if ((await getLootSplit(handle.db, id))!.ownerCut) withOwnerCut.push(id);
      expect(withOwnerCut).toContain(leva2);
      expect(await allConfirmed({ ownerUserId: owner }, { userId: owner })).toEqual(withOwnerCut);
    });

    it("situação: cada leva cai em um só balde (AC4, AC6)", async () => {
      expect(await allConfirmed({ ownerUserId: owner }, { situation: "paid_undone" })).toEqual([leva1]);
      expect(await allConfirmed({ ownerUserId: owner }, { situation: "reversed" })).toEqual([leva3, leva2]);
      expect(await allConfirmed({ ownerUserId: owner }, { situation: "confirmed" })).toEqual([leva4]);
    });

    it("período pelo dia de Brasília, com início inclusivo e fim exclusivo (AC4)", async () => {
      // leva1 confirmada 2026-04-10T23:00Z = 20h do dia 10 em Brasília; leva2 = 7h do dia 11.
      const dayTen = { from: T("2026-04-10T03:00:00Z"), until: T("2026-04-11T03:00:00Z") };
      expect(await allConfirmed({ ownerUserId: owner }, dayTen)).toEqual([leva1]);
      // O fim é exclusivo: a leva confirmada exatamente no instante final fica de fora.
      expect(await allConfirmed({ ownerUserId: owner }, { from: T("2026-04-10T23:00:00Z"), until: T("2026-04-10T23:00:00Z") })).toEqual([]);
      expect(await allConfirmed({ ownerUserId: owner }, { from: T("2026-04-10T23:00:00Z"), until: T("2026-04-10T23:00:01Z") })).toEqual([leva1]);
    });

    it("a fila: finalizado sem leva viva ou com rascunho, mais antigo primeiro (AC1)", async () => {
      const pending = await listPendingSettlements(handle.db, { scope: { ownerUserId: owner } });
      expect(pending.map((p) => [p.eventId, p.kind])).toEqual([
        [eventE3, "no_split"],
        [eventE4, "draft"],
        [eventE2, "no_split"],
      ]);
      expect(pending[1]!.draftSplitId).toBe(draftE4);
      // Evento cancelado e arquivado ficam de fora, como na Central.
      const ids = pending.map((p) => p.eventId);
      expect(ids).not.toContain(eventCancelled);
      expect(ids).not.toContain(eventArchived);
      // Evento com leva viva confirmada e sem rascunho não está na fila.
      expect(ids).not.toContain(eventE1);
      expect(ids).not.toContain(eventE8);
    });

    it("a staff vê a fila inteira, inclusive do outro dono", async () => {
      const pending = await listPendingSettlements(handle.db, { scope: {} });
      expect(pending.map((p) => p.eventId)).toContain(eventBPending);
      expect(pending.map((p) => p.eventId)).not.toContain(eventB);
    });

    it("número da leva é o da aba Acerto, e os totais saem das funções que ela usa (AC2, AC6)", async () => {
      const page = await listConfirmedLootSplits(handle.db, { scope: { ownerUserId: owner }, situation: "all", limit: 50 });
      const byId = new Map(page.splits.map((s) => [s.id, s]));
      // Três pessoas com a mesma presença: o arredondamento deixa resíduo, e o caller recebe a sobra já paga (SP3).
      // Por isso a conta fica na invariante (pago + carteira = total) e no oráculo da aba Acerto, não em valores fixos.
      const l1 = byId.get(leva1)!;
      expect(l1).toMatchObject({ number: 1, eventId: eventE1, paidUndoneCount: 1, situation: "paid_undone", reversal: null });
      expect(BigInt(l1.paidInGame.silver) + BigInt(l1.inWallet.silver)).toBe(3000n);
      expect(byId.get(leva2)).toMatchObject({ number: 2, situation: "reversed", inWallet: { people: 0, silver: "0" }, paidInGame: { people: 0, silver: "0" } });
      expect(byId.get(leva2)!.reversal).toMatchObject({ reason: "leva errada" });
      const l4 = byId.get(leva4)!;
      expect(l4).toMatchObject({ number: 1, eventId: eventE8, situation: "confirmed", paidUndoneCount: 0 });
      expect(BigInt(l4.paidInGame.silver) + BigInt(l4.inWallet.silver)).toBe(1200n);
      // A mesma conta que a aba Acerto faz, sobre o mesmo detalhe.
      for (const id of [leva1, leva2, leva3, leva4]) {
        const detail = await getLootSplit(handle.db, id);
        const { paidInGame, inWallet, paidUndoneCount, situation } = summarizeLootSplit(detail!);
        expect(byId.get(id)).toMatchObject({ paidInGame, inWallet, paidUndoneCount, situation });
      }
    });
  });

  describe("cursor estável com datas iguais e com microssegundo (AC6)", () => {
    it("pagina sem pular e sem repetir, com levas no mesmo instante e com microssegundo", async () => {
      const owner = await nextUser();
      const trio = [await nextUser(), await nextUser()];
      const event = await finishedEvent(owner.id, T("2026-05-01T22:00:00Z"), trio);
      const same = T("2026-05-02T10:00:00.500Z");
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) ids.push(await confirmedSplit(event.id, owner.id, 100n, same));
      // Duas levas ganham microssegundo depois do confirmar: é o que o Postgres grava e o Date não guarda.
      await handle.db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`update loot_splits set confirmed_at = '2026-05-02T10:00:00.500100Z' where id = ${ids[0]}`);
        await tx.execute(sql`update loot_splits set confirmed_at = '2026-05-02T10:00:00.500900Z' where id = ${ids[1]}`);
      });

      const full = (await listConfirmedLootSplits(handle.db, { scope: { ownerUserId: owner.id }, situation: "all", limit: 200 })).splits.map((s) => s.id);
      const paged: string[] = [];
      let cursor: { createdAt: Date; id: string } | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await listConfirmedLootSplits(handle.db, { scope: { ownerUserId: owner.id }, situation: "all", cursor, limit: 2 });
        paged.push(...page.splits.map((s) => s.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(full).toHaveLength(5);
      expect(paged).toEqual(full);
      expect(new Set(paged).size).toBe(5);
    });
  });

  describe("consultas por página não crescem com as levas", () => {
    it("o número de consultas da página é o mesmo com 1 leva ou com 10 (AC7)", async () => {
      const owner = await nextUser();
      const trio = [await nextUser(), await nextUser()];
      const event = await finishedEvent(owner.id, T("2026-06-01T22:00:00Z"), trio);
      for (let i = 0; i < 10; i += 1) await confirmedSplit(event.id, owner.id, 100n, T(`2026-06-02T10:0${i}:00Z`), [trio[0]!.id]);
      const selects = vi.spyOn(handle.db, "select");
      await listConfirmedLootSplits(handle.db, { scope: { ownerUserId: owner.id }, situation: "all", limit: 1 });
      const small = selects.mock.calls.length;
      selects.mockClear();
      await listConfirmedLootSplits(handle.db, { scope: { ownerUserId: owner.id }, situation: "all", limit: 10 });
      const large = selects.mock.calls.length;
      selects.mockRestore();
      expect(large).toBe(small);
    });
  });
});
