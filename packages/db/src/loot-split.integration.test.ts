import type { EventDto, LootSplitDto } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyEventTransition,
  confirmLootSplit,
  createDb,
  createEvent,
  createLootSplit,
  getEvent,
  getLedgerBalance,
  getLootSplit,
  getWithdrawalBalance,
  hasConfirmedLootSplit,
  hasDraftLootSplit,
  joinEventRole,
  listEventLootSplits,
  listEventPresence,
  setEventPresence,
  listEventRoles,
  listLedgerEntriesByReference,
  listWithdrawals,
  previewLootSplitReversal,
  reverseLedgerEntry,
  openVoiceSession,
  PAID_IN_GAME_MEMO,
  requestWithdrawal,
  runMigrations,
  reverseLootSplit,
  reversePaidInGame,
  settleWithdrawal,
  approveWithdrawal,
  saveEventTemplate,
  schema,
  setEventFee,
  updateEventDetails,
  setEventVoiceChannelId,
  updateLootSplitDraft,
  upsertUserByDiscordId,
  type DbHandle,
  type EventTransitionPrecondition,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de loot split não podem ser pulados");

const MIN = 60_000;
const NO_FEE = { type: "percent", value: 0n } as const;

describe.skipIf(!baseUrl)("rascunho de loot split (TASK-027, Postgres real)", () => {
  let handle: DbHandle;
  let templateId: string;
  let tankSlotName: string;
  let seq = 0;

  /** Conta nova; `discordId` é o snowflake que `voice_sessions` usa. */
  const nextUser = async (): Promise<{ id: string; discordId: string }> => {
    const discordId = `7300000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `split${seq}` });
    return { id: user.id, discordId };
  };

  const signUp = async (eventId: string, userId: string) => {
    const [slot] = await handle.db.select().from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.eventId, eventId));
    const joined = await joinEventRole(handle.db, { eventId, userId, slotId: slot!.id });
    if (!joined.ok) throw new Error(joined.reason);
  };

  /**
   * Evento levado até `finished`, com canal de voz e janela de presença conhecida. As inscrições são
   * feitas enquanto o evento está `open`, que é a única janela em que o repo aceita (TASK-022).
   */
  const finishedEvent = async (owner: string, channelId: string, startedAt: Date, finishedAt: Date, signUps: string[] = []): Promise<EventDto> => {
    const created = await createEvent(handle.db, {
      templateId,
      name: `Evento ${++seq}`,
      description: null,
      startsAt: null,
      signupsCloseAt: null,
      ownerUserId: owner,
      createdBy: owner,
    });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    const opened = await applyEventTransition(handle.db, id, "open");
    if (!opened.ok) throw new Error("não abriu");
    for (const userId of signUps) await signUp(id, userId);
    const running = await applyEventTransition(handle.db, id, "running");
    if (!running.ok) throw new Error("não iniciou");
    // O bot grava o canal no start; isso também carimba `presence_channel_id`.
    await setEventVoiceChannelId(handle.db, id, channelId);
    // Carimbos exatos: a janela de presença é start→finish (Q6).
    await handle.db.update(schema.events).set({ startedAt, finishedAt: null }).where(eq(schema.events.id, id));
    const finished = await applyEventTransition(handle.db, id, "finished", { at: finishedAt });
    if (!finished.ok) throw new Error("não finalizou");
    return (await getEvent(handle.db, id))!;
  };

  /** Sessão de voz fechada no canal, entre dois instantes. */
  const voice = async (discordUserId: string, channelId: string, from: Date, to: Date) => {
    const session = await openVoiceSession(handle.db, { discordUserId, channelId, at: from });
    await handle.db.update(schema.voiceSessions).set({ endedAt: to }).where(eq(schema.voiceSessions.id, session.id));
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_loot_split`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    const roles = await listEventRoles(handle.db);
    const tank = roles.find((r) => r.name === "Tank")!;
    tankSlotName = tank.name;
    const template = await saveEventTemplate(handle.db, {
      name: "Template do split",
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

  describe("percentual por tempo no canal entre start e finish (AC#1, Q5/Q6)", () => {
    it("rateia pela presença medida e guarda os milissegundos que originaram o número", async () => {
      const owner = await nextUser();
      const [a, b] = [await nextUser(), await nextUser()];
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-01T20:00:00.000Z");
      const finish = new Date("2026-03-01T22:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id, b.id]);
      // a ficou as 2h; b só a última hora.
      await voice(a.discordId, channel, start, finish);
      await voice(b.discordId, channel, new Date("2026-03-01T21:00:00.000Z"), finish);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 3_000_000n, fee: NO_FEE, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      const byNick = new Map(created.split.lines.map((l) => [l.discordUserId, l]));
      // A prata sai do percentual exibido (66,67% e 33,33%), não dos milissegundos: é o número que o
      // caller confere na tela e é exatamente o que a confirmação credita (TASK-028).
      expect(byNick.get(a.discordId)).toMatchObject({ shareBp: 6667, presenceMs: 120 * MIN, signedUp: true, amount: "2000100", roleName: tankSlotName });
      expect(byNick.get(b.discordId)).toMatchObject({ shareBp: 3333, presenceMs: 60 * MIN, amount: "999900" });
      expect(created.split.lines.reduce((s, l) => s + l.shareBp, 0)).toBe(10_000);
      expect(created.split.residualSilver).toBe("0");
      expect(created.split.status).toBe("draft");
      expect(created.split.createdByUserId).toBe(owner.id);
    });

    it("conta só o pedaço da sessão dentro da janela, e só no canal do evento", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-02T20:00:00.000Z");
      const finish = new Date("2026-03-02T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      // Entrou meia hora antes de começar e saiu meia hora depois de acabar: conta 1h, não 2h.
      await voice(a.discordId, channel, new Date("2026-03-02T19:30:00.000Z"), new Date("2026-03-02T21:30:00.000Z"));
      // Tempo em outro canal não conta (Q6).
      await voice(a.discordId, "outro-canal", start, finish);

      const presence = await listEventPresence(handle.db, event.id);
      expect(presence.find((p) => p.discordUserId === a.discordId)!.presenceMs).toBe(60 * MIN);
    });

    it("soma várias entradas e saídas da mesma pessoa no canal", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-03T20:00:00.000Z");
      const finish = new Date("2026-03-03T22:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, new Date("2026-03-03T20:20:00.000Z"));
      await voice(a.discordId, channel, new Date("2026-03-03T21:00:00.000Z"), new Date("2026-03-03T21:10:00.000Z"));

      const presence = await listEventPresence(handle.db, event.id);
      expect(presence.find((p) => p.discordUserId === a.discordId)!.presenceMs).toBe(30 * MIN);
    });

    it("a janela sobrevive ao canal apagado no finish (presence_channel_id)", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-04T20:00:00.000Z");
      const finish = new Date("2026-03-04T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, finish);
      // O bot apaga o canal no finish e zera voice_channel_id; o split nasce depois disso.
      await setEventVoiceChannelId(handle.db, event.id, null);
      const after = (await getEvent(handle.db, event.id))!;
      expect(after.voiceChannelId).toBeNull();
      expect(after.presenceChannelId).toBe(channel);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 100n, fee: NO_FEE, createdBy: null });
      if (!created.ok) throw new Error(created.reason);
      expect(created.split.lines.find((l) => l.discordUserId === a.discordId)).toMatchObject({ shareBp: 10_000, amount: "100" });
    });
  });

  describe("presente não inscrito entra com 0% (AC#2, Q7)", () => {
    it("aparece na lista com o tempo dele, sem participação, e sem diluir os inscritos", async () => {
      const owner = await nextUser();
      const inscrito = await nextUser();
      const intruso = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-05T20:00:00.000Z");
      const finish = new Date("2026-03-05T22:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [inscrito.id]);
      await voice(inscrito.discordId, channel, start, new Date("2026-03-05T21:00:00.000Z"));
      // O intruso ficou o dobro do tempo e mesmo assim não leva nada.
      await voice(intruso.discordId, channel, start, finish);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000_000n, fee: NO_FEE, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      const line = created.split.lines.find((l) => l.discordUserId === intruso.discordId)!;
      expect(line).toMatchObject({ signedUp: false, shareBp: 0, amount: "0", presenceMs: 120 * MIN, roleName: null });
      // A conta do painel é resolvida mesmo sem inscrição, para a staff poder decidir depois.
      expect(line.userId).toBe(intruso.id);
      expect(created.split.lines.find((l) => l.discordUserId === inscrito.discordId)).toMatchObject({ shareBp: 10_000, amount: "1000000" });
    });

    it("presente sem conta no painel entra com userId null, sem quebrar o rascunho", async () => {
      const owner = await nextUser();
      const inscrito = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-06T20:00:00.000Z");
      const finish = new Date("2026-03-06T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [inscrito.id]);
      await voice(inscrito.discordId, channel, start, finish);
      await voice("880000000000000099", channel, start, finish);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 500n, fee: NO_FEE, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      expect(created.split.lines.find((l) => l.discordUserId === "880000000000000099")).toMatchObject({ userId: null, nick: null, shareBp: 0, amount: "0" });
    });

    it("inscrito que nunca entrou na voz aparece com 0ms e 0%", async () => {
      const owner = await nextUser();
      const presente = await nextUser();
      const ausente = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-07T20:00:00.000Z");
      const finish = new Date("2026-03-07T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [presente.id, ausente.id]);
      await voice(presente.discordId, channel, start, finish);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 900n, fee: NO_FEE, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      expect(created.split.lines.find((l) => l.discordUserId === ausente.discordId)).toMatchObject({ signedUp: true, presenceMs: 0, shareBp: 0, amount: "0" });
    });

    it("o banco recusa dar participação a quem não estava inscrito", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-08T20:00:00.000Z");
      const finish = new Date("2026-03-08T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, finish);
      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 10n, fee: NO_FEE, createdBy: null });
      if (!created.ok) throw new Error(created.reason);

      await expect(
        handle.db.insert(schema.lootSplitLines).values({
          splitId: created.split.id,
          discordUserId: "990000000000000001",
          signedUp: false,
          presenceMs: 10,
          shareBp: 500,
          amountSilver: 5n,
        }),
      ).rejects.toThrow();
    });
  });

  describe("N splits por evento (AC#3, Q23)", () => {
    it("o mesmo evento aceita várias levas, cada uma fechando 100% do próprio total", async () => {
      const owner = await nextUser();
      const [a, b] = [await nextUser(), await nextUser()];
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-09T20:00:00.000Z");
      const finish = new Date("2026-03-09T22:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id, b.id]);
      await voice(a.discordId, channel, start, finish);
      await voice(b.discordId, channel, start, finish);

      const first = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000_000n, fee: NO_FEE, createdBy: owner.id });
      const second = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 500_001n, fee: { type: "fixed", value: 25_000n }, createdBy: owner.id });
      if (!first.ok || !second.ok) throw new Error("não criou os dois splits");
      expect(first.split.id).not.toBe(second.split.id);

      const splits = await listEventLootSplits(handle.db, event.id);
      expect(splits).toHaveLength(2);
      for (const split of splits) expect(split.lines.reduce((s, l) => s + l.shareBp, 0)).toBe(10_000);
      // Cada leva fecha o próprio total: linhas + sobra + taxa retida, nem um tostão a mais ou a menos.
      const closes = (split: (typeof splits)[number]) =>
        split.lines.reduce((s, l) => s + BigInt(l.amount), 0n) + BigInt(split.residualSilver) + BigInt(split.feeSilver);
      expect(closes(splits[0]!)).toBe(1_000_000n);
      expect(closes(splits[1]!)).toBe(500_001n);
      // A segunda leva tem taxa fixa de 25.000: sai antes da divisão (doc-005, "Taxa do split").
      expect(splits[1]!.feeSilver).toBe("25000");
      expect(splits[1]!.distributableSilver).toBe("475001");
      // A taxa é congelada por split: a segunda leva guardou a sua.
      expect(splits[1]!.fee).toEqual({ type: "fixed", value: "25000" });
    });

    it("a mesma pessoa nunca aparece duas vezes no mesmo split", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-10T20:00:00.000Z");
      const finish = new Date("2026-03-10T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, new Date("2026-03-10T20:20:00.000Z"));
      await voice(a.discordId, channel, new Date("2026-03-10T20:30:00.000Z"), finish);
      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 10n, fee: NO_FEE, createdBy: null });
      if (!created.ok) throw new Error(created.reason);
      expect(created.split.lines.filter((l) => l.discordUserId === a.discordId)).toHaveLength(1);

      await expect(
        handle.db.insert(schema.lootSplitLines).values({
          splitId: created.split.id,
          discordUserId: a.discordId,
          signedUp: true,
          presenceMs: 1,
          shareBp: 1,
          amountSilver: 1n,
        }),
      ).rejects.toThrow();
    });
  });

  describe("estado do evento (AC#4, Q26)", () => {
    const makeEvent = async (owner: string) => {
      const created = await createEvent(handle.db, {
        templateId,
        name: `Estado ${++seq}`,
        description: null,
        startsAt: null,
        signupsCloseAt: null,
        ownerUserId: owner,
        createdBy: owner,
      });
      if (!created.ok) throw new Error(created.reason);
      return created.event.id;
    };

    it("evento cancelado não aceita split", async () => {
      const owner = await nextUser();
      const id = await makeEvent(owner.id);
      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "Sem gente" });
      if (!cancelled.ok) throw new Error("não cancelou");
      expect(await createLootSplit(handle.db, { eventId: id, totalSilver: 100n, fee: NO_FEE, createdBy: owner.id })).toEqual({
        ok: false,
        reason: "invalid_status",
        status: "cancelled",
      });
      expect(await listEventLootSplits(handle.db, id)).toEqual([]);
    });

    it("evento que ainda não terminou não aceita split: a janela de presença não fechou", async () => {
      const owner = await nextUser();
      const id = await makeEvent(owner.id);
      for (const status of ["draft", "open", "running"] as const) {
        const result = await createLootSplit(handle.db, { eventId: id, totalSilver: 100n, fee: NO_FEE, createdBy: owner.id });
        expect(result).toEqual({ ok: false, reason: "invalid_status", status });
        if (status !== "running") {
          const next = status === "draft" ? "open" : "running";
          const moved = await applyEventTransition(handle.db, id, next);
          if (!moved.ok) throw new Error(`não foi para ${next}`);
        }
      }
    });

    it("evento arquivado não aceita split", async () => {
      const owner = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-11T20:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, new Date("2026-03-11T21:00:00.000Z"));
      const archived = await applyEventTransition(handle.db, event.id, "archived");
      if (!archived.ok) throw new Error("não arquivou");
      expect(await createLootSplit(handle.db, { eventId: event.id, totalSilver: 100n, fee: NO_FEE, createdBy: owner.id })).toEqual({
        ok: false,
        reason: "invalid_status",
        status: "archived",
      });
    });

    it("evento inexistente devolve not_found", async () => {
      expect(await createLootSplit(handle.db, { eventId: "00000000-0000-4000-8000-000000000000", totalSilver: 1n, fee: NO_FEE, createdBy: null })).toEqual({
        ok: false,
        reason: "not_found",
      });
    });

    it("rascunho aberto barra o arquivamento (TASK-044, AC#4)", async () => {
      const owner = await nextUser();
      const channel = `ch-${++seq}`;
      const event = await finishedEvent(owner.id, channel, new Date("2026-03-12T20:00:00.000Z"), new Date("2026-03-12T21:00:00.000Z"));
      expect(await hasDraftLootSplit(handle.db, event.id)).toBe(false);
      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 10n, fee: NO_FEE, createdBy: null });
      if (!created.ok) throw new Error(created.reason);
      expect(await hasDraftLootSplit(handle.db, event.id)).toBe(true);

      const blocked = await applyEventTransition(handle.db, event.id, "archived", {
        precondition: async (tx, { eventId }) => ((await hasDraftLootSplit(tx, eventId)) ? "tem rascunho" : null),
      });
      expect(blocked).toMatchObject({ ok: false, reason: "blocked", message: "tem rascunho" });
    });
  });

  describe("taxa do evento (doc-005: percentual ou fixo, sem teto, default do template)", () => {
    it("o evento herda a taxa default do template na criação, como cópia", async () => {
      const owner = await nextUser();
      const roles = await listEventRoles(handle.db);
      const template = await saveEventTemplate(handle.db, {
        name: `Template com taxa ${++seq}`,
        description: null,
        minPartySize: 1,
        maxPartySize: null,
        active: true,
        roles: [{ roleId: roles.find((r) => r.name === "Tank")!.id, slots: 5, buffunfaMin: 0n, buffunfaMax: 0n }],
      });
      if (!template.ok) throw new Error(template.reason);
      await handle.db
        .update(schema.eventTemplates)
        .set({ defaultFeeType: "percent", defaultFeeValue: 1500n })
        .where(eq(schema.eventTemplates.id, template.template.id));

      const created = await createEvent(handle.db, {
        templateId: template.template.id,
        name: `Herdeiro ${seq}`,
        description: null,
        startsAt: null,
        signupsCloseAt: null,
        ownerUserId: owner.id,
        createdBy: owner.id,
      });
      if (!created.ok) throw new Error(created.reason);
      expect(created.event.fee).toEqual({ type: "percent", value: "1500" });

      // Mexer no default do template depois não mexe no evento já criado.
      await handle.db.update(schema.eventTemplates).set({ defaultFeeValue: 9999n }).where(eq(schema.eventTemplates.id, template.template.id));
      expect((await getEvent(handle.db, created.event.id))!.fee).toEqual({ type: "percent", value: "1500" });
    });

    it("a taxa do evento é editável e aceita valor fixo sem teto", async () => {
      const owner = await nextUser();
      const channel = `ch-${++seq}`;
      const event = await finishedEvent(owner.id, channel, new Date("2026-03-13T20:00:00.000Z"), new Date("2026-03-13T21:00:00.000Z"));
      expect(event.fee).toEqual({ type: "percent", value: "0" });

      const updated = await setEventFee(handle.db, event.id, { type: "fixed", value: 9_007_199_254_740_993n });
      expect(updated!.fee).toEqual({ type: "fixed", value: "9007199254740993" });
      // Percentual acima de 100% é aceito: não há teto (decisão do usuário).
      expect((await setEventFee(handle.db, event.id, { type: "percent", value: 25_000n }))!.fee).toEqual({ type: "percent", value: "25000" });
    });

    it("nome e observação do evento são corrigíveis depois do finish, sem mexer no resto (TASK-029, AC#2)", async () => {
      const owner = await nextUser();
      const channel = `ch-${++seq}`;
      const event = await finishedEvent(owner.id, channel, new Date("2026-03-16T20:00:00.000Z"), new Date("2026-03-16T21:00:00.000Z"));

      const updated = await updateEventDetails(handle.db, event.id, { name: "Roads corrigida", description: "ponto em Martlock" });
      expect([updated!.name, updated!.description]).toEqual(["Roads corrigida", "ponto em Martlock"]);
      // Nada além dos dois campos se move: status, dono, taxa e a janela de presença continuam iguais.
      expect([updated!.status, updated!.ownerUserId, updated!.fee, updated!.presenceChannelId]).toEqual([
        event.status,
        event.ownerUserId,
        event.fee,
        event.presenceChannelId,
      ]);
      expect((await updateEventDetails(handle.db, event.id, { name: "Sem observação", description: null }))!.description).toBeNull();
      expect(await updateEventDetails(handle.db, "00000000-0000-4000-8000-000000000000", { name: "x", description: null })).toBeNull();
    });

    it("taxa negativa é recusada pelo banco, no evento e no template", async () => {
      const owner = await nextUser();
      const channel = `ch-${++seq}`;
      const event = await finishedEvent(owner.id, channel, new Date("2026-03-14T20:00:00.000Z"), new Date("2026-03-14T21:00:00.000Z"));
      await expect(handle.db.update(schema.events).set({ feeValue: -1n }).where(eq(schema.events.id, event.id))).rejects.toThrow();
      await expect(handle.db.update(schema.eventTemplates).set({ defaultFeeValue: -1n }).where(eq(schema.eventTemplates.id, templateId))).rejects.toThrow();
    });

    it("o split congela a taxa do evento no instante do rascunho", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-15T20:00:00.000Z");
      const finish = new Date("2026-03-15T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, finish);

      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: { type: "percent", value: 1000n }, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      await setEventFee(handle.db, event.id, { type: "fixed", value: 777n });
      expect((await getLootSplit(handle.db, created.split.id))!.fee).toEqual({ type: "percent", value: "1000" });
      // A taxa congelada é a que foi aplicada: 10% de 1000 retidos, 900 divididos (TASK-028).
      const reread = (await getLootSplit(handle.db, created.split.id))!;
      expect(reread.feeSilver).toBe("100");
      expect(reread.distributableSilver).toBe("900");
      expect(reread.lines[0]!.amount).toBe("900");
    });
  });

  describe("leitura do split", () => {
    it("split inexistente devolve null e evento sem split devolve lista vazia", async () => {
      expect(await getLootSplit(handle.db, "00000000-0000-4000-8000-000000000000")).toBeNull();
      expect(await listEventLootSplits(handle.db, "00000000-0000-4000-8000-000000000000")).toEqual([])
    });

    it("apagar o evento leva os splits junto, mas a conta do membro não é apagável", async () => {
      const owner = await nextUser();
      const a = await nextUser();
      const channel = `ch-${++seq}`;
      const start = new Date("2026-03-16T20:00:00.000Z");
      const finish = new Date("2026-03-16T21:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
      await voice(a.discordId, channel, start, finish);
      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 10n, fee: NO_FEE, createdBy: null });
      if (!created.ok) throw new Error(created.reason);

      // Conta com linha de split é histórico do evento (mesma regra do ledger, Q10).
      await expect(handle.db.delete(schema.users).where(eq(schema.users.id, a.id))).rejects.toThrow();
      await handle.db.delete(schema.events).where(eq(schema.events.id, event.id));
      expect(await getLootSplit(handle.db, created.split.id)).toBeNull();
    });

    it("presença de evento inexistente é lista vazia", async () => {
      expect(await listEventPresence(handle.db, "00000000-0000-4000-8000-000000000000")).toEqual([]);
    });
  });

  /**
   * Confirmação e edição (TASK-028). Tudo aqui contra Postgres de verdade de propósito: o que garante
   * a idempotência e a imutabilidade é o banco (trava de linha e triggers), não o JavaScript.
   */
  describe("edição e confirmação do split (TASK-028)", () => {
    /** Evento finalizado com dois inscritos presentes em partes diferentes da janela. */
    const twoPeopleEvent = async (fee: { type: "percent" | "fixed"; value: bigint }, total: bigint) => {
      const owner = await nextUser();
      const [a, b] = [await nextUser(), await nextUser()];
      const channel = `ch-c${++seq}`;
      const start = new Date("2026-04-01T20:00:00.000Z");
      const middle = new Date("2026-04-01T21:00:00.000Z");
      const finish = new Date("2026-04-01T22:00:00.000Z");
      const event = await finishedEvent(owner.id, channel, start, finish, [a.id, b.id]);
      await voice(a.discordId, channel, start, finish);
      await voice(b.discordId, channel, middle, finish);
      const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: total, fee, createdBy: owner.id });
      if (!created.ok) throw new Error(created.reason);
      return { owner, a, b, event, split: created.split };
    };

    const balances = async (...ids: string[]) => Promise.all(ids.map((id) => getLedgerBalance(handle.db, id, "silver")));

    describe("edição do rascunho (AC#1)", () => {
      it("mudar só o total recalcula a prata de todo mundo sem mexer nos percentuais", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 3_000n);
        expect(split.lines.map((l) => [l.shareBp, l.amount])).toEqual([
          [6667, "2000"],
          [3333, "999"],
        ]);
        const updated = await updateLootSplitDraft(handle.db, split.id, { totalSilver: 30_000n });
        if (!updated.ok) throw new Error(updated.reason);
        expect(updated.split.totalSilver).toBe("30000");
        expect(updated.split.lines.map((l) => [l.shareBp, l.amount])).toEqual([
          [6667, "20001"],
          [3333, "9999"],
        ]);
      });

      it("editar a presença redistribui a prata do rascunho (PE1, PE2)", async () => {
        const { event, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        // Medidos 2h e 1h: 66,67% e 33,33%. O caller diz que os dois participaram igual.
        expect(split.lines.map((l) => l.shareBp)).toEqual([6667, 3333]);
        const updated = await setEventPresence(handle.db, event.id, {
          entries: [
            { discordUserId: a.discordId, presenceBp: 10_000 },
            { discordUserId: b.discordId, presenceBp: 10_000 },
          ],
          actorUserId: null,
        });
        expect(updated.ok).toBe(true);
        const after = (await getLootSplit(handle.db, split.id))!;
        expect(after.lines.map((l) => [l.presenceBp, l.shareBp, l.amount])).toEqual([
          [10_000, 5000, "500"],
          [10_000, 5000, "500"],
        ]);
        expect(after.residualSilver).toBe("0");
      });

      it("a presença NÃO precisa somar 100%: 10% e 10% dividem meio a meio (PE1)", async () => {
        const { event, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        await setEventPresence(handle.db, event.id, {
          entries: [
            { discordUserId: a.discordId, presenceBp: 1000 },
            { discordUserId: b.discordId, presenceBp: 1000 },
          ],
          actorUserId: null,
        });
        const after = (await getLootSplit(handle.db, split.id))!;
        expect(after.lines.map((l) => l.shareBp)).toEqual([5000, 5000]);
        expect(after.lines.map((l) => l.amount)).toEqual(["500", "500"]);
      });

      it("a lista é parcial: mexer na presença de um não mexe na do outro (PE1)", async () => {
        const { event, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: a.discordId, presenceBp: 5000 }], actorUserId: null });
        const present = await listEventPresence(handle.db, event.id);
        expect(present.find((p) => p.discordUserId === a.discordId)!.presenceBp).toBe(5000);
        // b continua com a medição: 1h de uma call de 2h.
        expect(present.find((p) => p.discordUserId === b.discordId)!.presenceBp).toBe(5000);
        expect((await getLootSplit(handle.db, split.id))!.lines.map((l) => l.shareBp)).toEqual([5000, 5000]);
      });

      it("a medição crua fica ao lado da presença editada, para a tela explicar a diferença (PE3)", async () => {
        const { event, a } = await twoPeopleEvent(NO_FEE, 1_000n);
        await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: a.discordId, presenceBp: 2500 }], actorUserId: null });
        const linha = (await listEventPresence(handle.db, event.id)).find((p) => p.discordUserId === a.discordId)!;
        expect(linha).toMatchObject({ presenceBp: 2500, measuredPresenceBp: 10_000 });
      });

      it("dar presença a quem apareceu sem inscrição o faz receber (PE6, AC#6)", async () => {
        const owner = await nextUser();
        const a = await nextUser();
        const intruso = await nextUser();
        const channel = `ch-c${++seq}`;
        const start = new Date("2026-04-02T20:00:00.000Z");
        const finish = new Date("2026-04-02T22:00:00.000Z");
        const event = await finishedEvent(owner.id, channel, start, finish, [a.id]);
        await voice(a.discordId, channel, start, finish);
        await voice(intruso.discordId, channel, start, finish);
        const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: NO_FEE, createdBy: owner.id });
        if (!created.ok) throw new Error(created.reason);
        // Nasce com presença 0 mesmo tendo ficado a call inteira: incluir é gesto explícito.
        expect(created.split.lines.find((l) => !l.signedUp)).toMatchObject({ presenceBp: 0, shareBp: 0, amount: "0" });

        const updated = await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: intruso.discordId, presenceBp: 10_000 }], actorUserId: owner.id });
        expect(updated.ok).toBe(true);
        const after = (await getLootSplit(handle.db, created.split.id))!;
        expect(after.lines.find((l) => !l.signedUp)).toMatchObject({ shareBp: 5000, amount: "500" });
      });

      it("presença editada depois NÃO muda a leva confirmada, e vale para a próxima (PE4)", async () => {
        const { event, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        const congelado = confirmed.split.lines.map((l) => [l.presenceBp, l.shareBp, l.amount]);
        expect(congelado).toEqual([
          [10_000, 6667, "666"],
          [5000, 3333, "333"],
        ]);

        await setEventPresence(handle.db, event.id, {
          entries: [
            { discordUserId: a.discordId, presenceBp: 10_000 },
            { discordUserId: b.discordId, presenceBp: 10_000 },
          ],
          actorUserId: null,
        });
        // A leva confirmada é a mesma, linha por linha: o ledger dela já existe.
        expect((await getLootSplit(handle.db, split.id))!.lines.map((l) => [l.presenceBp, l.shareBp, l.amount])).toEqual(congelado);

        // A leva seguinte nasce com a presença nova.
        const proxima = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: NO_FEE, createdBy: null });
        if (!proxima.ok) throw new Error(proxima.reason);
        expect(proxima.split.lines.map((l) => l.shareBp)).toEqual([5000, 5000]);
      });

      it("editar presença de evento que não está finalizado é recusado (Q26)", async () => {
        const { event, a, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: null })).ok).toBe(true);
        expect((await applyEventTransition(handle.db, event.id, "archived")).ok).toBe(true);
        expect(await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: a.discordId, presenceBp: 1 }], actorUserId: null })).toMatchObject({
          ok: false,
          reason: "event_not_editable",
          status: "archived",
        });
      });

      it("split inexistente é not_found", async () => {
        expect(await updateLootSplitDraft(handle.db, "00000000-0000-4000-8000-000000000000", { totalSilver: 1n })).toEqual({ ok: false, reason: "not_found" });
      });

      it("evento arquivado não aceita edição (Q26)", async () => {
        const { event, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        expect(confirmed.ok).toBe(true);
        const archived = await applyEventTransition(handle.db, event.id, "archived");
        expect(archived.ok).toBe(true);
        const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1n, fee: NO_FEE, createdBy: null });
        expect(created).toMatchObject({ ok: false, reason: "invalid_status", status: "archived" });
      });
    });

    describe("confirmação lança no ledger (AC#2)", () => {
      it("soma de presenças zero é recusada, sem dividir por zero (AC#7)", async () => {
        const { event, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const zerado = await setEventPresence(handle.db, event.id, {
          entries: [
            { discordUserId: a.discordId, presenceBp: 0 },
            { discordUserId: b.discordId, presenceBp: 0 },
          ],
          actorUserId: null,
        });
        expect(zerado.ok).toBe(true);
        expect(await confirmLootSplit(handle.db, split.id, { actorUserId: null })).toEqual({ ok: false, reason: "refused", refusal: "zero_presence" });
        // E nada foi lançado.
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toEqual([]);
        expect((await getLootSplit(handle.db, split.id))!.status).toBe("draft");
      });

      it("taxa fixa maior que o total é recusada: sem isso o distribuível ficaria negativo", async () => {
        const { split } = await twoPeopleEvent({ type: "fixed", value: 5_000n }, 1_000n);
        expect((await getLootSplit(handle.db, split.id))!.distributableSilver).toBe("0");
        expect(await confirmLootSplit(handle.db, split.id, { actorUserId: null })).toEqual({ ok: false, reason: "refused", refusal: "fee_exceeds_total" });
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toEqual([]);
      });

      it("a soma dos créditos é exatamente o total do split, com taxa e sobra no dono (AC#2, Q23)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        expect(split.feeSilver).toBe("100000");
        expect(split.distributableSilver).toBe("900000");

        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        expect(confirmed.alreadyConfirmed).toBe(false);
        expect(confirmed.split).toMatchObject({ status: "confirmed", confirmedByUserId: owner.id });
        expect(confirmed.split.confirmedAt).not.toBeNull();

        const entries = await listLedgerEntriesByReference(handle.db, "loot_split", split.id);
        expect(entries.map((e) => e.kind).sort()).toEqual(["split_fee", "split_payout", "split_payout"]);
        // 100% da prata do split saiu em lançamento, nem um tostão a mais nem a menos.
        expect(entries.reduce((sum, e) => sum + e.amount, 0n)).toBe(1_000_000n);
        const [saldoA, saldoB, saldoOwner] = await balances(a.id, b.id, owner.id);
        expect(saldoA).toBe(600_030n);
        expect(saldoB).toBe(299_970n);
        // Taxa (100.000) + sobra do arredondamento (0), tudo num lançamento só.
        expect(saldoOwner).toBe(100_000n);
        expect(saldoA + saldoB + saldoOwner).toBe(1_000_000n);
      });

      it("taxa em valor fixo e sobra de arredondamento vão juntas para o dono num lançamento só (Q23)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "fixed", value: 7n }, 1_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const entries = await listLedgerEntriesByReference(handle.db, "loot_split", split.id);
        expect(entries.reduce((sum, e) => sum + e.amount, 0n)).toBe(1_000n);
        const fee = entries.find((e) => e.kind === "split_fee")!;
        expect(fee.userId).toBe(owner.id);
        expect(fee.amount).toBe(7n + BigInt(confirmed.split.residualSilver));
        const [saldoA, saldoB] = await balances(a.id, b.id);
        expect(saldoA + saldoB + fee.amount).toBe(1_000n);
      });

      it("split sem loot nenhum confirma sem lançar nada: o ledger recusa lançamento de zero", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 0n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        expect(confirmed.ok).toBe(true);
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toEqual([]);
        expect((await getLootSplit(handle.db, split.id))!.status).toBe("confirmed");
      });

      it("prata acima de 2^53 chega inteira na carteira (Q20)", async () => {
        const total = 9_007_199_254_740_993_000n;
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, total);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const [saldoA, saldoB, saldoOwner] = await balances(a.id, b.id, owner.id);
        expect(saldoA + saldoB + saldoOwner).toBe(total);
      });
    });

    describe("split pago no jogo (TASK-081, SP1 a SP4)", () => {
      /** Saques do usuário, com o lançamento de cada um, lidos direto do banco. */
      const withdrawalsOf = async (userId: string) => {
        const rows = await listWithdrawals(handle.db, { userId });
        const entries = await handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.userId, userId));
        return rows.map((w) => ({ w, entry: entries.find((e) => e.id === w.ledgerEntryId) }));
      };
      const lineOf = (split: { lines: { id: string; userId: string | null }[] }, userId: string) => split.lines.find((l) => l.userId === userId)!.id;

      it("marcado recebe crédito e saque liquidado do mesmo valor, na mesma confirmação; saldo líquido zero (AC#2, AC#3)", async () => {
        const { owner, a, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const credit = (await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).find((e) => e.userId === a.id)!;
        expect(credit).toMatchObject({ kind: "split_payout", amount: 600_030n });
        const [{ w, entry }] = await withdrawalsOf(a.id);
        expect(w).toMatchObject({ amount: "600030", status: "settled", decidedByUserId: owner.id, settledByUserId: owner.id });
        expect(w.settlementNote).toContain(split.id);
        // O débito é lançamento novo, amarrado ao saque, com o mesmo instante da confirmação.
        expect(entry).toMatchObject({ amount: -600_030n, kind: "withdrawal", referenceType: "withdrawal", referenceId: w.id, createdBy: owner.id, memo: PAID_IN_GAME_MEMO });
        expect(w.settledAt).toBe(confirmed.split.confirmedAt);
        expect(await getLedgerBalance(handle.db, a.id, "silver")).toBe(0n);
        expect(confirmed.paidInGame.map((p) => [p.userId, p.amount, p.withdrawalId])).toContainEqual([a.id, 600_030n, w.id]);
      });

      it("desmarcado só recebe o crédito e pede saque normalmente pela fila (AC#4)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        expect(confirmed.ok).toBe(true);
        expect(await withdrawalsOf(b.id)).toEqual([]);
        expect(await getWithdrawalBalance(handle.db, b.id)).toMatchObject({ balance: 333_300n, available: 333_300n });
        const pedido = await requestWithdrawal(handle.db, { userId: b.id, amount: 333_300n });
        expect(pedido).toMatchObject({ ok: true, withdrawal: { status: "pending" } });
      });

      it("taxa e sobra do dono entram pagas automaticamente, mesmo com ninguém marcado (AC#5, SP3)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "fixed", value: 7n }, 1_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const ownerSilver = 7n + BigInt(confirmed.split.residualSilver);
        const [{ w }] = await withdrawalsOf(owner.id);
        expect(w).toMatchObject({ amount: ownerSilver.toString(), status: "settled" });
        expect(confirmed.paidInGame).toEqual([expect.objectContaining({ userId: owner.id, amount: ownerSilver, lineId: null })]);
        expect(await getLedgerBalance(handle.db, owner.id, "silver")).toBe(0n);
        expect(await balances(a.id, b.id)).toEqual([662n, 330n]);
      });

      it("nenhum saque pago no jogo cai na fila da staff (AC#6)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: split.lines.map((l) => l.id), markedBy: owner.id } });
        const fila = await listWithdrawals(handle.db, { status: ["pending", "approved"] });
        expect(fila.filter((w) => [owner.id, a.id, b.id].includes(w.userId))).toEqual([]);
        expect((await balances(a.id, b.id, owner.id)).every((v) => v === 0n)).toBe(true);
      });

      it("sem paidInGame o comportamento é o de antes: nenhum saque nasce", async () => {
        const { owner, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id });
        expect(confirmed).toMatchObject({ ok: true, paidInGame: [] });
        expect(await withdrawalsOf(owner.id)).toEqual([]);
      });

      it("linha de outro split é recusada e nada é lançado (tudo ou nada)", async () => {
        const { owner, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const outro = await twoPeopleEvent(NO_FEE, 1_000n);
        const result = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [outro.split.lines[0]!.id], markedBy: owner.id } });
        expect(result).toEqual({ ok: false, reason: "unknown_lines" });
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toEqual([]);
        expect((await getLootSplit(handle.db, split.id))!.status).toBe("draft");
      });

      it("falha no meio desfaz crédito e saque juntos (mesma transação, AC#2)", async () => {
        const { owner, a, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        // markedBy inexistente viola a FK de settled_by só no insert do saque, depois dos créditos.
        const failed = await confirmLootSplit(handle.db, split.id, {
          actorUserId: owner.id,
          paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: "00000000-0000-4000-8000-000000000000" },
        }).then(
          () => null,
          (e: unknown) => e,
        );
        expect(failed).not.toBeNull();
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toEqual([]);
        expect(await withdrawalsOf(a.id)).toEqual([]);
        expect((await getLootSplit(handle.db, split.id))!.status).toBe("draft");
      });

      it("depois de confirmado não há como marcar como pago: a reconfirmação ignora a lista (SP4)", async () => {
        const { owner, a, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } });
        const again = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        expect(again).toMatchObject({ ok: true, alreadyConfirmed: true, paidInGame: [] });
        expect(await withdrawalsOf(a.id)).toEqual([]);
        expect(await getLedgerBalance(handle.db, a.id, "silver")).toBe(666n);
      });

      it("duas confirmações SIMULTÂNEAS marcando pago geram crédito e saque uma vez só", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 500n }, 1_000_000n);
        const input = { actorUserId: owner.id, paidInGame: { lineIds: split.lines.map((l) => l.id), markedBy: owner.id } };
        const results = await Promise.all(Array.from({ length: 10 }, () => confirmLootSplit(handle.db, split.id, input)));
        expect(results.every((r) => r.ok)).toBe(true);
        expect(results.filter((r) => r.ok && !r.alreadyConfirmed)).toHaveLength(1);
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toHaveLength(3);
        for (const user of [a, b, owner]) {
          const ws = await withdrawalsOf(user.id);
          expect(ws).toHaveLength(1);
          expect(await getLedgerBalance(handle.db, user.id, "silver")).toBe(0n);
        }
      });
    });

    describe("desfazer o pago no jogo (TASK-097)", () => {
      /** Leva confirmada com todo mundo pago no jogo: taxa de 10% para o dono, dois participantes. */
      const paidSplit = async (fee: { type: "percent" | "fixed"; value: bigint } = { type: "percent", value: 1000n }) => {
        const ctx = await twoPeopleEvent(fee, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, ctx.split.id, {
          actorUserId: ctx.owner.id,
          paidInGame: { lineIds: ctx.split.lines.map((l) => l.id), markedBy: ctx.owner.id },
        });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const of = (userId: string) => confirmed.paidInGame.find((p) => p.userId === userId)!;
        return { ...ctx, confirmed: confirmed.split, of };
      };
      const entriesOf = (userId: string) => handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.userId, userId));
      const undo = (splitId: string, withdrawalIds: string[], actorUserId: string, reason = "marcado por engano") =>
        reversePaidInGame(handle.db, splitId, { withdrawalIds, reason, actorUserId });

      it("a leva confirmada diz quem foi pago no jogo, por quem e quando, e quem ficou na carteira (AC#1)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        const lineA = split.lines.find((l) => l.userId === a.id)!.id;
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineA], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        const paid = confirmed.split.lines.find((l) => l.userId === a.id)!.payment!;
        expect(paid).toMatchObject({ amount: "600030", markedAt: confirmed.split.confirmedAt, reversal: null });
        expect(paid.markedByNick).toMatch(/^split/);
        expect(confirmed.split.lines.find((l) => l.userId === b.id)!.payment).toBeNull();
        expect(confirmed.split.ownerCut).toMatchObject({ userId: owner.id, amount: "100000", payment: { amount: "100000", reversal: null } });
      });

      it("devolve exatamente o valor da pessoa por estorno do débito, sem editar nem apagar lançamento (AC#3)", async () => {
        const { owner, a, b, split, of } = await paidSplit();
        const before = await entriesOf(a.id);
        const result = await undo(split.id, [of(a.id).withdrawalId], owner.id);
        expect(result).toMatchObject({ ok: true, reversed: [{ userId: a.id, amount: of(a.id).amount }] });
        expect(await balances(a.id, b.id, owner.id)).toEqual([of(a.id).amount, 0n, 0n]);
        const after = await entriesOf(a.id);
        expect(after).toHaveLength(before.length + 1);
        expect(after).toEqual(expect.arrayContaining(before));
        expect(after.find((e) => e.kind === "reversal")).toMatchObject({
          reversalOf: of(a.id).ledgerEntryId,
          amount: of(a.id).amount,
          createdBy: owner.id,
          memo: "Pagamento no jogo desfeito: marcado por engano",
        });
        const line = (await getLootSplit(handle.db, split.id))!.lines.find((l) => l.userId === a.id)!;
        expect(line.payment!.reversal).toMatchObject({ reason: "marcado por engano" });
        expect(line.payment!.reversal!.byNick).toMatch(/^split/);
      });

      it("desfaz várias e todas de uma vez, incluindo taxa e sobra (AC#2, AC#6)", async () => {
        const { owner, a, b, split, of } = await paidSplit();
        const all = [of(a.id), of(b.id), of(owner.id)];
        expect(await undo(split.id, all.map((p) => p.withdrawalId), owner.id)).toMatchObject({ ok: true });
        expect(await balances(a.id, b.id, owner.id)).toEqual(all.map((p) => p.amount));
        const relida = (await getLootSplit(handle.db, split.id))!;
        expect(relida.ownerCut!.payment!.reversal).not.toBeNull();
        expect(relida.lines.every((l) => l.payment!.reversal !== null)).toBe(true);
      });

      it("o dono que também participou tem dois pagamentos, cada um desfeito por si (AC#6)", async () => {
        const owner = await nextUser();
        const other = await nextUser();
        const channel = `ch-c${++seq}`;
        const start = new Date("2026-04-02T20:00:00.000Z");
        const finish = new Date("2026-04-02T21:00:00.000Z");
        const event = await finishedEvent(owner.id, channel, start, finish, [owner.id, other.id]);
        await voice(owner.discordId, channel, start, finish);
        await voice(other.discordId, channel, start, finish);
        const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: { type: "fixed", value: 100n }, createdBy: owner.id });
        if (!created.ok) throw new Error(created.reason);
        const confirmed = await confirmLootSplit(handle.db, created.split.id, {
          actorUserId: owner.id,
          paidInGame: { lineIds: created.split.lines.map((l) => l.id), markedBy: owner.id },
        });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        const cut = confirmed.split.ownerCut!.payment!;
        const share = confirmed.split.lines.find((l) => l.userId === owner.id)!.payment!;
        expect([cut.amount, share.amount]).toEqual(["100", "450"]);
        await undo(created.split.id, [cut.withdrawalId], owner.id);
        expect(await getLedgerBalance(handle.db, owner.id, "silver")).toBe(100n);
        const relida = (await getLootSplit(handle.db, created.split.id))!;
        expect(relida.lines.find((l) => l.userId === owner.id)!.payment!.reversal).toBeNull();
      });

      it("repetir o desfazer não credita de novo (AC#4)", async () => {
        const { owner, a, b, split, of } = await paidSplit();
        await undo(split.id, [of(a.id).withdrawalId], owner.id);
        expect(await undo(split.id, [of(a.id).withdrawalId], owner.id)).toEqual({ ok: true, reversed: [] });
        // Lista que mistura já desfeito com pendente: só o pendente entra.
        const mixed = await undo(split.id, [of(a.id).withdrawalId, of(b.id).withdrawalId], owner.id);
        expect(mixed).toMatchObject({ ok: true, reversed: [{ userId: b.id }] });
        expect(await balances(a.id, b.id)).toEqual([of(a.id).amount, of(b.id).amount]);
      });

      it("dez chamadas SIMULTÂNEAS creditam uma vez só (AC#4)", async () => {
        const { owner, a, b, split, of } = await paidSplit();
        const ids = [of(a.id).withdrawalId, of(b.id).withdrawalId];
        const results = await Promise.all(Array.from({ length: 10 }, (_, i) => undo(split.id, i % 2 ? ids : [...ids].reverse(), owner.id)));
        expect(results.every((r) => r.ok)).toBe(true);
        expect(results.flatMap((r) => (r.ok ? r.reversed : []))).toHaveLength(2);
        expect(await balances(a.id, b.id)).toEqual([of(a.id).amount, of(b.id).amount]);
      });

      it("o saque desfeito deixa de ser `settled` em toda leitura, não se liquida de novo, e o valor pode ser pedido (AC#5)", async () => {
        const { owner, a, split, of } = await paidSplit();
        const id = of(a.id).withdrawalId;
        await undo(split.id, [id], owner.id);
        expect(await listWithdrawals(handle.db, { userId: a.id, status: ["settled"] })).toEqual([]);
        expect(await listWithdrawals(handle.db, { userId: a.id, status: ["reversed"] })).toMatchObject([{ id, status: "reversed", reversalReason: "marcado por engano" }]);
        expect(await listWithdrawals(handle.db, { userId: a.id, status: ["settled", "reversed"] })).toHaveLength(1);
        expect(await settleWithdrawal(handle.db, id, { actorUserId: owner.id, note: "de novo" })).toEqual({ ok: false, reason: "invalid", from: "reversed" });
        expect(await approveWithdrawal(handle.db, id, { actorUserId: owner.id })).toEqual({ ok: false, reason: "invalid", from: "reversed" });
        const amount = of(a.id).amount;
        expect(await getWithdrawalBalance(handle.db, a.id)).toMatchObject({ available: amount });
        expect(await requestWithdrawal(handle.db, { userId: a.id, amount })).toMatchObject({ ok: true, withdrawal: { status: "pending" } });
      });

      it("vale com o evento arquivado (AC#7)", async () => {
        const { owner, a, event, split, of } = await paidSplit();
        expect(await applyEventTransition(handle.db, event.id, "archived")).toMatchObject({ ok: true });
        expect(await undo(split.id, [of(a.id).withdrawalId], owner.id)).toMatchObject({ ok: true });
        expect(await getLedgerBalance(handle.db, a.id, "silver")).toBe(of(a.id).amount);
      });

      it("pagamento de outra leva, rascunho e leva inexistente são recusados sem creditar nada", async () => {
        const first = await paidSplit();
        const second = await paidSplit();
        const ids = [first.of(first.a.id).withdrawalId, second.of(second.a.id).withdrawalId];
        expect(await undo(first.split.id, ids, first.owner.id)).toEqual({ ok: false, reason: "unknown_payments" });
        expect(await balances(first.a.id, second.a.id)).toEqual([0n, 0n]);
        const draft = await twoPeopleEvent(NO_FEE, 10n);
        expect(await undo(draft.split.id, [ids[0]!], draft.owner.id)).toEqual({ ok: false, reason: "not_confirmed", status: "draft" });
        expect(await undo("00000000-0000-4000-8000-000000000000", [ids[0]!], first.owner.id)).toEqual({ ok: false, reason: "not_found" });
      });

      it("depois de a leva inteira ser estornada, desfazer o pago zera a conta da pessoa (não deixa negativa)", async () => {
        const { owner, a, split, of } = await paidSplit();
        await reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id });
        await undo(split.id, [of(a.id).withdrawalId], owner.id);
        expect(await getLedgerBalance(handle.db, a.id, "silver")).toBe(0n);
      });
    });

    describe("idempotência e concorrência (AC#4)", () => {
      it("confirmar duas vezes em sequência não credita duas vezes", async () => {
        const { a, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const first = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        const second = await confirmLootSplit(handle.db, split.id, { actorUserId: null });
        expect(first).toMatchObject({ ok: true, alreadyConfirmed: false });
        expect(second).toMatchObject({ ok: true, alreadyConfirmed: true });
        // Dois pagamentos e o lançamento da sobra do arredondamento para o dono: um conjunto só.
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toHaveLength(3);
        expect(await getLedgerBalance(handle.db, a.id, "silver")).toBe(666n);
      });

      it("duas confirmações SIMULTÂNEAS, em conexões diferentes, lançam um único conjunto (AC#4)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 500n }, 1_000_000n);
        const [first, second] = await Promise.all([
          confirmLootSplit(handle.db, split.id, { actorUserId: owner.id }),
          confirmLootSplit(handle.db, split.id, { actorUserId: owner.id }),
        ]);
        expect(first.ok && second.ok).toBe(true);
        // Uma das duas fez o trabalho; a outra chegou depois da trava e não lançou nada.
        expect([first, second].filter((r) => r.ok && r.alreadyConfirmed)).toHaveLength(1);
        const entries = await listLedgerEntriesByReference(handle.db, "loot_split", split.id);
        expect(entries).toHaveLength(3);
        expect(entries.reduce((sum, e) => sum + e.amount, 0n)).toBe(1_000_000n);
        const [saldoA, saldoB, saldoOwner] = await balances(a.id, b.id, owner.id);
        expect(saldoA + saldoB + saldoOwner).toBe(1_000_000n);
      });

      it("dez confirmações simultâneas continuam dando um conjunto só", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const results = await Promise.all(Array.from({ length: 10 }, () => confirmLootSplit(handle.db, split.id, { actorUserId: null })));
        expect(results.every((r) => r.ok)).toBe(true);
        expect(results.filter((r) => r.ok && !r.alreadyConfirmed)).toHaveLength(1);
        // 1.000.000 fecha exato entre os dois (66,67% + 33,33%): sem sobra, sem lançamento do dono.
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toHaveLength(2);
      });
    });

    describe("split confirmado é imutável; correção é estorno", () => {
      /** O driver embrulha o erro do Postgres; a frase da trigger está na causa. */
      const expectBlockedByTrigger = async (query: Promise<unknown>) => {
        const error = await query.then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(error).not.toBeNull();
        const messages: string[] = [];
        for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) messages.push(String((e as { message?: unknown }).message ?? ""));
        expect(messages.join(" | ")).toMatch(/imutavel/);
      };

      it("o banco recusa UPDATE e DELETE num split confirmado e nas linhas dele", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: null })).ok).toBe(true);
        await expectBlockedByTrigger(handle.db.update(schema.lootSplits).set({ totalSilver: 1n }).where(eq(schema.lootSplits.id, split.id)));
        await expectBlockedByTrigger(handle.db.delete(schema.lootSplits).where(eq(schema.lootSplits.id, split.id)));
        await expectBlockedByTrigger(handle.db.update(schema.lootSplitLines).set({ shareBp: 1 }).where(eq(schema.lootSplitLines.splitId, split.id)));
        await expectBlockedByTrigger(handle.db.delete(schema.lootSplitLines).where(eq(schema.lootSplitLines.splitId, split.id)));
      });

      it("editar split confirmado pelo repo é recusado antes de tocar no banco", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: null })).ok).toBe(true);
        expect(await updateLootSplitDraft(handle.db, split.id, { totalSilver: 5n })).toEqual({ ok: false, reason: "not_draft", status: "confirmed" });
      });

      it("estorno devolve o saldo de todo mundo a zero, sem apagar lançamento nenhum", async () => {
        const { owner, a, b, split } = await twoPeopleEvent({ type: "percent", value: 1000n }, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id })).ok).toBe(true);
        const estorno = await reverseLootSplit(handle.db, split.id, { reason: "loot contado errado", actorUserId: owner.id });
        expect(estorno).toMatchObject({ ok: true, reversed: 3 });
        const [saldoA, saldoB, saldoOwner] = await balances(a.id, b.id, owner.id);
        expect([saldoA, saldoB, saldoOwner]).toEqual([0n, 0n, 0n]);
        // Os originais continuam lá: o extrato mostra as duas metades (Q24).
        const entries = await listLedgerEntriesByReference(handle.db, "loot_split", split.id);
        expect(entries).toHaveLength(6);
        expect(entries.filter((e) => e.kind === "reversal")).toHaveLength(3);
        expect(entries.filter((e) => e.kind === "reversal").every((e) => e.memo === "loot contado errado")).toBe(true);
        // E o split continua confirmado: ele aconteceu.
        expect((await getLootSplit(handle.db, split.id))!.status).toBe("confirmed");
      });

      it("estornar duas vezes não duplica o estorno", async () => {
        const { owner, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id })).ok).toBe(true);
        expect(await reverseLootSplit(handle.db, split.id, { reason: "errado", actorUserId: null })).toMatchObject({ ok: true });
        expect(await reverseLootSplit(handle.db, split.id, { reason: "errado", actorUserId: null })).toEqual({ ok: false, reason: "already_reversed" });
      });

      it("rascunho não tem o que estornar", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect(await reverseLootSplit(handle.db, split.id, { reason: "errado", actorUserId: null })).toEqual({ ok: false, reason: "not_confirmed", status: "draft" });
      });
    });

    describe("estorno da leva com pago no jogo (TASK-098)", () => {
      /** Prévia antes, estorno depois: o saldo que a prévia promete tem de ser o saldo que o estorno deixa. */
      const previewAndReverse = async (splitId: string, reverse: () => Promise<unknown>) => {
        const previewed = await previewLootSplitReversal(handle.db, splitId);
        if (!previewed.ok) throw new Error(previewed.reason);
        const people = previewed.preview.people;
        for (const p of people) expect(await getLedgerBalance(handle.db, p.userId, "silver")).toBe(p.balanceSilver);
        await reverse();
        for (const p of people) expect(await getLedgerBalance(handle.db, p.userId, "silver")).toBe(p.balanceAfterSilver);
        return previewed.preview;
      };
      const reversalsOf = async (userId: string, referenceType: "loot_split" | "withdrawal") =>
        (await handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.userId, userId))).filter(
          (e) => e.kind === "reversal" && e.referenceType === referenceType,
        );
      const lineOf = (split: LootSplitDto, userId: string) => split.lines.find((l) => l.userId === userId)!.id;
      const withdrawalId = (c: { paidInGame: { userId: string; withdrawalId: string }[] }, userId: string) => c.paidInGame.find((p) => p.userId === userId)!.withdrawalId;

      it("(a) paga no jogo: estornar a leva deixa a pessoa em zero, não devendo o crédito (TASK-098, AC#2)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        expect(await balances(a.id)).toEqual([0n]);
        const preview = await previewAndReverse(split.id, () => reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }));
        expect(preview.people.find((p) => p.userId === a.id)).toMatchObject({ creditSilver: 666_700n, paidInGameSilver: 666_700n, balanceSilver: 0n, balanceAfterSilver: 0n });
        expect(await balances(a.id, b.id, owner.id)).toEqual([0n, 0n, 0n]);
      });

      it("(b) não paga, prata na carteira: estornar zera quem recebeu na carteira (TASK-098, AC#2)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } })).ok).toBe(true);
        expect(await balances(a.id, b.id)).toEqual([666_700n, 333_300n]);
        const preview = await previewAndReverse(split.id, () => reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }));
        expect(preview.people.find((p) => p.userId === b.id)).toMatchObject({ creditSilver: 333_300n, paidInGameSilver: 0n, balanceAfterSilver: 0n });
        expect(await balances(a.id, b.id, owner.id)).toEqual([0n, 0n, 0n]);
      });

      it("(c) pago desfeito antes (TASK-097), depois leva estornada: zero, e o débito não é estornado de novo (TASK-098, AC#3)", async () => {
        const { owner, a, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const payment = withdrawalId(confirmed, a.id);
        expect(await reversePaidInGame(handle.db, split.id, { withdrawalIds: [payment], reason: "marcado por engano", actorUserId: owner.id })).toMatchObject({ ok: true, reversed: [{ userId: a.id }] });
        expect(await balances(a.id)).toEqual([666_700n]);
        const preview = await previewAndReverse(split.id, () => reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }));
        expect(preview.people.find((p) => p.userId === a.id)).toMatchObject({ creditSilver: 666_700n, paidInGameSilver: 0n, balanceAfterSilver: 0n });
        expect(await balances(a.id)).toEqual([0n]);
        // Um estorno do débito do saque: o desfazer de antes. O estorno da leva não acrescenta outro.
        expect(await reversalsOf(a.id, "withdrawal")).toHaveLength(1);
      });

      it("(d) prata na carteira já sacada pela fila: fica em -valor, e o saque da fila não é estornado (TASK-098, AC#4)", async () => {
        const { owner, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } })).ok).toBe(true);
        const pedido = await requestWithdrawal(handle.db, { userId: b.id, amount: 333_300n });
        if (!pedido.ok) throw new Error(JSON.stringify(pedido));
        expect(await approveWithdrawal(handle.db, pedido.withdrawal.id, { actorUserId: owner.id })).toMatchObject({ ok: true });
        expect(await settleWithdrawal(handle.db, pedido.withdrawal.id, { actorUserId: owner.id, note: "pago em prata" })).toMatchObject({ ok: true });
        expect(await balances(b.id)).toEqual([0n]);
        const preview = await previewAndReverse(split.id, () => reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }));
        expect(preview.people.find((p) => p.userId === b.id)).toMatchObject({ creditSilver: 333_300n, paidInGameSilver: 0n, balanceSilver: 0n, balanceAfterSilver: -333_300n });
        expect(await balances(b.id)).toEqual([-333_300n]);
        expect(await reversalsOf(b.id, "withdrawal")).toHaveLength(0);
        expect(await listWithdrawals(handle.db, { userId: b.id, status: ["settled"] })).toMatchObject([{ id: pedido.withdrawal.id, status: "settled" }]);
      });

      it("estorno e aprovação que pegam o usuário e o saque em ordens diferentes não dão deadlock (TASK-098, revisão de concorrência)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        const wid = withdrawalId(confirmed, a.id);
        let started!: () => void;
        const holding = new Promise<void>((resolve) => (started = resolve));
        // Aprovação na ordem de `lockWithdrawal`: trava o usuário e, só depois, o saque da leva.
        const approval = handle.db.transaction(async (tx) => {
          await tx.execute(sql`select id from users where id = ${b.id} for update`);
          started();
          // Tempo para o estorno chegar e, se a ordem estiver errada, já travar o saque.
          await new Promise((resolve) => setTimeout(resolve, 500));
          await tx.execute(sql`select id from withdrawals where id = ${wid} for update`);
        });
        await holding;
        const reversal = reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id });
        const [approvalOutcome, reversalOutcome] = await Promise.allSettled([approval, reversal]);
        expect(approvalOutcome.status, approvalOutcome.status === "rejected" ? String(approvalOutcome.reason) : "").toBe("fulfilled");
        expect(reversalOutcome.status, reversalOutcome.status === "rejected" ? String(reversalOutcome.reason) : "").toBe("fulfilled");
        expect(reversalOutcome.status === "fulfilled" && reversalOutcome.value).toMatchObject({ ok: true });
        expect(await balances(a.id, b.id)).toEqual([0n, 0n]);
      });

      it("pedido de saque concorrente ao estorno: ou entra na fila antes e fica visível, ou é recusado por saldo (repetido, TASK-098)", async () => {
        for (let round = 0; round < 6; round++) {
          const { owner, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
          const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } });
          if (!confirmed.ok) throw new Error(confirmed.reason);
          const credit = (await balances(b.id))[0]!;
          const [reversal, pedido] = await Promise.all([
            reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }),
            requestWithdrawal(handle.db, { userId: b.id, amount: credit }),
          ]);
          expect(reversal).toMatchObject({ ok: true });
          // Nunca os dois ok com o saldo já devolvido: se o pedido entrou, entrou com o saldo de antes e fica na fila.
          const reserved = (await getWithdrawalBalance(handle.db, b.id)).reserved;
          if (pedido.ok) expect(reserved).toBe(credit);
          else {
            expect(pedido.reason).toBe("insufficient");
            expect(reserved).toBe(0n);
          }
          expect(await balances(b.id)).toEqual([0n]);
        }
      });

      it("evento arquivado entre a leitura e a transação: o estorno recusa e não cria lançamento (TASK-098, revisão de arquivamento)", async () => {
        const { owner, a, b, event, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } })).ok).toBe(true);
        const antes = await balances(a.id, b.id);
        // O serviço já leu o evento como finalizado: o arquivamento chega depois, direto no banco.
        await handle.db.execute(sql`update events set status = 'archived', archived_at = now() where id = ${event.id}`);
        expect(await reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id })).toEqual({ ok: false, reason: "event_not_editable", status: "archived" });
        expect(await balances(a.id, b.id)).toEqual(antes);
        expect(await reversalsOf(a.id, "loot_split")).toHaveLength(0);
        expect(await reversalsOf(b.id, "loot_split")).toHaveLength(0);
        const [row] = await handle.db.select({ reversedAt: schema.lootSplits.reversedAt }).from(schema.lootSplits).where(eq(schema.lootSplits.id, split.id));
        expect(row!.reversedAt).toBeNull();
      });

      it("evento arquivado: o desfazer do pago no jogo continua permitido (TASK-098, AC#7)", async () => {
        const { owner, a, event, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        await handle.db.execute(sql`update events set status = 'archived', archived_at = now() where id = ${event.id}`);
        const desfeito = await reversePaidInGame(handle.db, split.id, { withdrawalIds: [withdrawalId(confirmed, a.id)], reason: "marcado por engano", actorUserId: owner.id });
        expect(desfeito).toMatchObject({ ok: true });
        expect(await listWithdrawals(handle.db, { userId: a.id, status: ["reversed"] })).toHaveLength(1);
      });

      it("prévia mostra o saque pendente da fila por pessoa, sem mexer no saldo (TASK-098, aviso de fila)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [], markedBy: owner.id } })).ok).toBe(true);
        // b pede a prata toda da leva e o pedido fica pending: reserva, mas o ledger ainda não saiu.
        const pedido = await requestWithdrawal(handle.db, { userId: b.id, amount: 333_300n });
        if (!pedido.ok) throw new Error(JSON.stringify(pedido));
        const before = await previewLootSplitReversal(handle.db, split.id);
        if (!before.ok) throw new Error(before.reason);
        expect(before.preview.people.find((p) => p.userId === b.id)).toMatchObject({ creditSilver: 333_300n, balanceSilver: 333_300n, balanceAfterSilver: 0n, pendingWithdrawalSilver: 333_300n });
        expect(before.preview.people.find((p) => p.userId === a.id)).toMatchObject({ pendingWithdrawalSilver: 0n });
        // A prévia não reserva nem cancela nada: o pedido continua pending e o saldo não muda.
        expect(await listWithdrawals(handle.db, { userId: b.id, status: ["pending"] })).toMatchObject([{ id: pedido.withdrawal.id, status: "pending" }]);
        expect(await balances(b.id)).toEqual([333_300n]);
      });

      it("(e) dono com participação e taxa, as duas pagas no jogo: zero, nas duas linhas (TASK-098, AC#2, AC#6)", async () => {
        const owner = await nextUser();
        const other = await nextUser();
        const channel = `ch-e${++seq}`;
        const start = new Date("2026-04-03T20:00:00.000Z");
        const finish = new Date("2026-04-03T21:00:00.000Z");
        const event = await finishedEvent(owner.id, channel, start, finish, [owner.id, other.id]);
        await voice(owner.discordId, channel, start, finish);
        await voice(other.discordId, channel, start, finish);
        const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: { type: "fixed", value: 100n }, createdBy: owner.id });
        if (!created.ok) throw new Error(created.reason);
        const confirmed = await confirmLootSplit(handle.db, created.split.id, {
          actorUserId: owner.id,
          paidInGame: { lineIds: created.split.lines.map((l) => l.id), markedBy: owner.id },
        });
        if (!confirmed.ok) throw new Error(confirmed.reason);
        expect(await balances(owner.id, other.id)).toEqual([0n, 0n]);
        const preview = await previewAndReverse(created.split.id, () => reverseLootSplit(handle.db, created.split.id, { reason: "loot errado", actorUserId: owner.id }));
        // Uma pessoa só, com a participação e a taxa somadas.
        expect(preview.people.filter((p) => p.userId === owner.id)).toHaveLength(1);
        expect(preview.people.find((p) => p.userId === owner.id)).toMatchObject({ creditSilver: 550n, paidInGameSilver: 550n, balanceAfterSilver: 0n });
        expect(await balances(owner.id, other.id)).toEqual([0n, 0n]);
        expect(await reversalsOf(owner.id, "loot_split")).toHaveLength(2);
      });

      it("(f) dois estornos SIMULTÂNEOS da mesma leva: o efeito acontece uma vez (TASK-098, AC#4)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } })).ok).toBe(true);
        const results = await Promise.all(Array.from({ length: 4 }, () => reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id })));
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results.filter((r) => !r.ok && r.reason === "already_reversed")).toHaveLength(3);
        expect(await balances(a.id, b.id, owner.id)).toEqual([0n, 0n, 0n]);
        expect(await reversalsOf(a.id, "loot_split")).toHaveLength(1);
        expect(await reversalsOf(a.id, "withdrawal")).toHaveLength(1);
        expect(await reversalsOf(b.id, "loot_split")).toHaveLength(1);
      });

      it("(g) estorno da leva e desfazer do pago SIMULTÂNEOS: saldo zero, sem crédito dobrado e sem deadlock (TASK-098, AC#4)", async () => {
        const { owner, a, b, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        const payment = withdrawalId(confirmed, a.id);
        const [leva, desfazer] = await Promise.all([
          reverseLootSplit(handle.db, split.id, { reason: "loot errado", actorUserId: owner.id }),
          reversePaidInGame(handle.db, split.id, { withdrawalIds: [payment], reason: "marcado por engano", actorUserId: owner.id }),
        ]);
        expect(leva.ok).toBe(true);
        expect(desfazer.ok).toBe(true);
        expect(await balances(a.id, b.id, owner.id)).toEqual([0n, 0n, 0n]);
        expect(await reversalsOf(a.id, "loot_split")).toHaveLength(1);
        expect(await reversalsOf(a.id, "withdrawal")).toHaveLength(1);
      });

      it("legado: leva estornada pela versão antiga com o pago no jogo ainda ativo é corrigida por 'Desfazer pago no jogo' e zera a conta", async () => {
        const { owner, a, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        // Estado que o código antigo deixava: créditos estornados, pago no jogo intacto, e a marca de estorno
        // que o preenchimento da migration 0033 teria gravado.
        for (const entry of await listLedgerEntriesByReference(handle.db, "loot_split", split.id))
          await reverseLedgerEntry(handle.db, entry.id, { reason: "loot errado", actorUserId: owner.id });
        await handle.db.update(schema.lootSplits).set({ reversedAt: new Date(), reversedBy: owner.id, reversalReason: "loot errado" }).where(eq(schema.lootSplits.id, split.id));
        expect(await balances(a.id)).toEqual([-666_700n]);
        // A prévia de uma leva já estornada não oferece nada.
        expect(await previewLootSplitReversal(handle.db, split.id)).toEqual({ ok: false, reason: "already_reversed" });
        expect(await reversePaidInGame(handle.db, split.id, { withdrawalIds: [withdrawalId(confirmed, a.id)], reason: "corrigido", actorUserId: owner.id })).toMatchObject({ ok: true, reversed: [{ userId: a.id }] });
        expect(await balances(a.id)).toEqual([0n]);
        expect(await reverseLootSplit(handle.db, split.id, { reason: "de novo", actorUserId: owner.id })).toEqual({ ok: false, reason: "already_reversed" });
      });

      it("pago no jogo sem ator: a leva não é estornada e nada muda (o banco exige quem desfez o saque)", async () => {
        const { owner, a, split } = await twoPeopleEvent(NO_FEE, 1_000_000n);
        const confirmed = await confirmLootSplit(handle.db, split.id, { actorUserId: owner.id, paidInGame: { lineIds: [lineOf(split, a.id)], markedBy: owner.id } });
        if (!confirmed.ok) throw new Error(JSON.stringify(confirmed));
        expect(await reverseLootSplit(handle.db, split.id, { reason: "job", actorUserId: null })).toEqual({ ok: false, reason: "actor_required" });
        expect(await balances(a.id)).toEqual([0n]);
        expect((await getLootSplit(handle.db, split.id))!.reversal).toBeNull();
      });

      it("prévia recusa rascunho e leva inexistente", async () => {
        const { split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect(await previewLootSplitReversal(handle.db, split.id)).toEqual({ ok: false, reason: "not_confirmed", status: "draft" });
        expect(await previewLootSplitReversal(handle.db, "00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, reason: "not_found" });
      });
    });

    describe("evento com split confirmado (AC#5, Q26)", () => {
      it("evento finalizado não pode ser cancelado, com ou sem split confirmado", async () => {
        const { event, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: null })).ok).toBe(true);
        expect(await hasConfirmedLootSplit(handle.db, event.id)).toBe(true);
        // A máquina de estados é quem garante: de `finished` só se vai para `archived`.
        const cancelled = await applyEventTransition(handle.db, event.id, "cancelled");
        expect(cancelled).toMatchObject({ ok: false, reason: "invalid", from: "finished" });
        expect((await getEvent(handle.db, event.id))!.status).toBe("finished");
        // E a prata continua lá.
        expect(await listLedgerEntriesByReference(handle.db, "loot_split", split.id)).toHaveLength(3);
      });

      it("rascunho pendente barra o arquivamento; confirmar libera", async () => {
        const { event, split } = await twoPeopleEvent(NO_FEE, 1_000n);
        const precondition: EventTransitionPrecondition = async (tx, { eventId }) => ((await hasDraftLootSplit(tx, eventId)) ? "tem rascunho" : null);
        expect(await applyEventTransition(handle.db, event.id, "archived", { precondition })).toMatchObject({ ok: false, reason: "blocked" });
        expect((await confirmLootSplit(handle.db, split.id, { actorUserId: null })).ok).toBe(true);
        expect(await hasDraftLootSplit(handle.db, event.id)).toBe(false);
        expect(await applyEventTransition(handle.db, event.id, "archived", { precondition })).toMatchObject({ ok: true });
      });
    });
  });
});
