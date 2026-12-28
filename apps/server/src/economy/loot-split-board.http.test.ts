import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  applyEventTransition,
  confirmLootSplit,
  createDb,
  createEvent,
  createLootSplit,
  createSession,
  getEvent,
  grantRole,
  joinEventRole,
  listEventRoles,
  openVoiceSession,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "@albion-hub/db";
import type { LootSplitBoardPageDto, PendingSettlementsDto, Role } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP da página de levas não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const NO_FEE = { type: "percent", value: 0n } as const;

/**
 * Página de levas (TASK-103, parte 1) pela HTTP: permissão (membro 403, sem sessão 401, caller só nos
 * próprios eventos, staff e admin veem tudo), filtro inválido 400, cursor inválido 400 e não 500, pessoa e
 * evento alheios vazios, e a fila que só responde a `all` e `pending`.
 */
describe.skipIf(!baseUrl)("GET /api/loot-splits e /pending (TASK-103)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let templateId: string;
  let seq = 0;
  let staff: string;
  let admin: string;
  let callerA: string;
  let callerB: string;
  let member: string;
  let idA: string;
  let idB: string;
  let eventA: string;
  let eventB: string;
  let levaA1: string;
  let levaA2: string;
  let levaB: string;
  let personA: string;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_loot_split_board`;
    target.pathname = `/${name}`;
    const adm = createDb(baseUrl!, { max: 1 });
    await adm.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await adm.db.execute(sql.raw(`create database "${name}"`));
    await adm.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: target.toString(),
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      PUBLIC_URL,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");

    staff = await login("750000000000000001", ["member", "staff"]);
    admin = await login("750000000000000002", ["member", "admin"]);
    callerA = await login("750000000000000003", ["member", "caller"]);
    callerB = await login("750000000000000004", ["member", "caller"]);
    member = await login("750000000000000005", ["member"]);
    idA = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000003", discordUsername: "ca" })).id;
    idB = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000004", discordUsername: "cb" })).id;
    personA = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000009", discordUsername: "pessoa" })).id;

    const tank = (await listEventRoles(handle.db)).find((r) => r.name === "Tank")!;
    const template = await saveEventTemplate(handle.db, {
      name: "Template HTTP das levas",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: tank.id, slots: 20, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!template.ok) throw new Error(template.reason);
    templateId = template.template.id;

    eventA = await finishedEvent(idA, "2026-07-01T22:00:00Z");
    levaA1 = await leva(eventA, idA, 300n, "2026-07-01T23:00:00Z", [personA]);
    levaA2 = await leva(eventA, idA, 600n, "2026-07-02T10:00:00Z", [personA]);
    eventB = await finishedEvent(idB, "2026-07-03T22:00:00Z");
    levaB = await leva(eventB, idB, 900n, "2026-07-03T23:00:00Z", [personA]);
    await finishedEvent(idB, "2026-07-04T22:00:00Z"); // evento de B sem leva: só a fila
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function login(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return `ah_session=${token}`;
  }

  /** Evento finalizado no instante dado, com a `personA` presente no canal (presença para a leva). */
  async function finishedEvent(owner: string, finishedAt: string): Promise<string> {
    const created = await createEvent(handle.db, { templateId, name: `Levas HTTP ${++seq}`, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    await applyEventTransition(handle.db, id, "open");
    const [slot] = await handle.db.select().from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.eventId, id));
    await joinEventRole(handle.db, { eventId: id, userId: personA, slotId: slot!.id });
    await applyEventTransition(handle.db, id, "running");
    const channel = `ch-http-levas-${id}`;
    await setEventVoiceChannelId(handle.db, id, channel);
    const end = new Date(finishedAt);
    const start = new Date(end.getTime() - 2 * 3_600_000);
    await handle.db.update(schema.events).set({ startedAt: start, finishedAt: null }).where(eq(schema.events.id, id));
    const session = await openVoiceSession(handle.db, { discordUserId: "750000000000000009", channelId: channel, at: start });
    await handle.db.update(schema.voiceSessions).set({ endedAt: end }).where(eq(schema.voiceSessions.id, session.id));
    await applyEventTransition(handle.db, id, "finished", { at: end });
    expect((await getEvent(handle.db, id))!.status).toBe("finished");
    return id;
  }

  async function leva(eventId: string, owner: string, total: bigint, at: string, paidUserIds: string[]): Promise<string> {
    const created = await createLootSplit(handle.db, { eventId, totalSilver: total, fee: NO_FEE, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const lineIds = created.split.lines.filter((l) => l.userId !== null && paidUserIds.includes(l.userId)).map((l) => l.id);
    const confirmed = await confirmLootSplit(handle.db, created.split.id, { actorUserId: owner, at: new Date(at), paidInGame: { lineIds, markedBy: owner } });
    if (!confirmed.ok) throw new Error(confirmed.reason);
    return created.split.id;
  }

  const get = (path: string, cookie: string | null) => {
    const req = request(app.getHttpServer()).get(path);
    if (cookie) req.set("Cookie", cookie);
    return req;
  };

  describe("autorização", () => {
    it("sem sessão é 401 e membro é 403, nas duas rotas", async () => {
      expect((await get("/api/loot-splits", null)).status).toBe(401);
      expect((await get("/api/loot-splits/pending", null)).status).toBe(401);
      expect((await get("/api/loot-splits", member)).status).toBe(403);
      expect((await get("/api/loot-splits/pending", member)).status).toBe(403);
    });

    it("caller vê só as levas dos próprios eventos; evento alheio vem vazio, sem 403 que revele existência", async () => {
      const mine = (await get("/api/loot-splits", callerA)).body as LootSplitBoardPageDto;
      expect(mine.splits.map((s) => s.id)).toEqual([levaA2, levaA1]);
      const alheio = await get(`/api/loot-splits?eventId=${eventB}`, callerA);
      expect(alheio.status).toBe(200);
      expect(alheio.body.splits).toEqual([]);
      const pessoa = await get(`/api/loot-splits?userId=${personA}&eventId=${eventB}`, callerA);
      expect(pessoa.body.splits).toEqual([]);
      const fila = await get(`/api/loot-splits/pending?eventId=${eventB}`, callerA);
      expect(fila.body.pending).toEqual([]);
    });

    it("staff e admin veem todas as levas e a fila inteira", async () => {
      for (const cookie of [staff, admin]) {
        const body = (await get("/api/loot-splits", cookie)).body as LootSplitBoardPageDto;
        expect(body.splits.map((s) => s.id)).toEqual(expect.arrayContaining([levaA1, levaA2, levaB]));
        const pending = (await get("/api/loot-splits/pending", cookie)).body as PendingSettlementsDto;
        expect(pending.pending.length).toBeGreaterThan(0);
      }
    });

    it("caller B não vê as levas de A", async () => {
      const body = (await get("/api/loot-splits", callerB)).body as LootSplitBoardPageDto;
      expect(body.splits.map((s) => s.id)).toEqual([levaB]);
    });
  });

  describe("contrato e validação", () => {
    it("responde sem cache, com prata em string e número da leva", async () => {
      const res = await get("/api/loot-splits", staff);
      expect(res.headers["cache-control"]).toBe("no-store");
      const first = res.body.splits.find((s: { id: string }) => s.id === levaA1);
      expect(first).toMatchObject({ eventId: eventA, number: 1, totalSilver: "300", situation: "confirmed", paidInGame: { people: 1, silver: "300" } });
    });

    it("filtro desconhecido, repetido ou inválido é 400 antes da consulta", async () => {
      expect((await get("/api/loot-splits?evento=x", staff)).status).toBe(400);
      expect((await get(`/api/loot-splits?eventId=${eventA}&eventId=${eventA}`, staff)).status).toBe(400);
      expect((await get("/api/loot-splits?situation=quitada", staff)).status).toBe(400);
      expect((await get("/api/loot-splits?from=2026-02-30", staff)).status).toBe(400);
      expect((await get("/api/loot-splits?limit=500", staff)).status).toBe(400);
    });

    it("cursor malformado é 400, nunca 500", async () => {
      const res = await get("/api/loot-splits?cursor=lixo", staff);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe("Cursor inválido.");
    });

    it("a fila responde só a 'todas' ou 'a fechar', e não casa com pessoa", async () => {
      expect(((await get("/api/loot-splits/pending?situation=confirmed", staff)).body as PendingSettlementsDto).pending).toEqual([]);
      expect(((await get(`/api/loot-splits/pending?userId=${personA}`, staff)).body as PendingSettlementsDto).pending).toEqual([]);
      expect(((await get("/api/loot-splits?situation=pending", staff)).body as LootSplitBoardPageDto).splits).toEqual([]);
    });

    it("pagina pelo cursor sem repetir nem pular", async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const res = await get(`/api/loot-splits?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, staff);
        expect(res.status).toBe(200);
        seen.push(...(res.body as LootSplitBoardPageDto).splits.map((s) => s.id));
        cursor = (res.body as LootSplitBoardPageDto).nextCursor;
        if (!cursor) break;
      }
      const all = ((await get("/api/loot-splits?limit=200", staff)).body as LootSplitBoardPageDto).splits.map((s) => s.id);
      expect(seen).toEqual(all);
    });
  });
});
