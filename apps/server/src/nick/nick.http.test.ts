import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, listRoles, runMigrations, schema, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { ALBION_PLAYER_LOOKUP } from "../members/albion-lookup.token.js";
import { NickRequestService, type NickRequestedEvent } from "../members/nick-request.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de nick não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
/** Membro aprovado que todo registro de teste indica (TASK-123): quem precisa de indicação manda este nick. */
const REFERRER_NICK = "Indicador";
const timeline = new FakeTimelinePublisher();
/** Só este nick trava a consulta Albion: prova que o pedido espera no máximo 3 s (TASK-016 AC#2). Os outros respondem na hora. */
const HANGING_NICK = "SemEspera";
const albionCalls: string[] = [];
const fakeAlbion = {
  lookup: (nick: string) => {
    albionCalls.push(nick);
    return nick === HANGING_NICK ? new Promise<never>(() => undefined) : Promise.resolve({ status: "unavailable" as const, region: "americas" as const, checkedAt: new Date().toISOString() });
  },
};

describe.skipIf(!baseUrl)("nick do usuário HTTP (TASK-012, Q14/Q31)", () => {
  let app: INestApplication;
  let handle: DbHandle;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_nick`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] })
      .overrideProvider(ALBION_PLAYER_LOOKUP)
      .useValue(fakeAlbion)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    await member("600000000000000990", REFERRER_NICK);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function member(discordId: string, gameNick: string | null = null) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` });
    await grantRole(handle.db, user.id, "member");
    if (gameNick) await handle.db.update(schema.users).set({ gameNick }).where(eq(schema.users.id, user.id));
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { user, cookie: `ah_session=${token}` };
  }

  const post = (cookie: string | null, body: unknown, origin = PUBLIC_URL) => {
    const req = request(app.getHttpServer()).post("/api/me/nick").set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return req.send({ referrerNick: REFERRER_NICK, ...(body as object) });
  };

  it("API Albion travada atrasa o pedido no máximo 3 s e não o derruba (TASK-118, item 2; TASK-016 AC#2)", async () => {
    const { cookie } = await member("600000000000000077");
    const started = Date.now();
    const res = await post(cookie, { nick: HANGING_NICK }).timeout(5_000);
    expect(res.status).toBe(201);
    expect(Date.now() - started).toBeGreaterThan(2_500);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(albionCalls).toContain(HANGING_NICK);
  });

  it("sem sessão: 401 no GET e no POST", async () => {
    expect((await request(app.getHttpServer()).get("/api/me/nick")).status).toBe(401);
    expect((await post(null, { nick: "Ravenmoor" })).status).toBe(401);
  });

  it("usuário logado sem papel não pede nick (403)", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "600000000000000009", discordUsername: "semPapel" });
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    expect((await post(`ah_session=${token}`, { nick: "SemPapel" })).status).toBe(403);
  });

  it("envia nick e a solicitação fica pending (AC#1)", async () => {
    const { cookie } = await member("600000000000000001");
    const empty = await request(app.getHttpServer()).get("/api/me/nick").set("Cookie", cookie);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ gameNick: null, referralRequired: true, pending: null, lastRejection: null });

    const res = await post(cookie, { nick: "  Ravenmoor " });
    expect(res.status).toBe(201);
    expect(res.body.pending).toMatchObject({ nick: "Ravenmoor", status: "pending" });

    const after = await request(app.getHttpServer()).get("/api/me/nick").set("Cookie", cookie);
    expect(after.headers["cache-control"]).toBe("no-store");
    expect(after.body.pending.nick).toBe("Ravenmoor");
  });

  it("segunda solicitação troca o nick da pendente, sem duplicar (AC#2)", async () => {
    const { user, cookie } = await member("600000000000000002");
    timeline.clear();
    const first = await post(cookie, { nick: "Thalya" });
    const second = await post(cookie, { nick: "ThalyaReal" });
    expect(second.status).toBe(200);
    // Timeline (TASK-077): o membro é ator e alvo; a correção da pendência também aparece.
    expect(timeline.entries.filter((e) => e.action === "account.nick_requested")).toEqual([
      {
        action: "account.nick_requested",
        summary: "Nick pedido: Thalya",
        actor: { kind: "user", userId: user.id, name: "u002", discordId: "600000000000000002" },
        target: { name: "u002", id: user.id, discordId: "600000000000000002" },
        recordId: first.body.pending.id,
        details: [{ name: "Nick pedido", value: "Thalya" }],
      },
      expect.objectContaining({ action: "account.nick_requested", summary: "Pedido de nick corrigido: ThalyaReal", recordId: first.body.pending.id }),
    ]);
    expect(second.body.pending.id).toBe(first.body.pending.id);
    // A indicação gravada também cai na timeline (referral.declared); aqui só interessa a da pendência.
    expect(timeline.entries.filter((e) => e.action === "account.nick_requested")).toHaveLength(2);
    const rows = await handle.db.select().from(schema.nickRequests).where(eq(schema.nickRequests.userId, user.id));
    expect(rows.map((r) => [r.nick, r.status])).toEqual([["ThalyaReal", "pending"]]);
  });

  it("membro aprovado pede troca: pendência criada, nick vigente e acesso mantidos (AC#3)", async () => {
    const { user, cookie } = await member("600000000000000003", "Grimwald");
    const res = await post(cookie, { nick: "GrimwaldII" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ gameNick: "Grimwald", pending: { nick: "GrimwaldII", status: "pending" } });
    expect(await listRoles(handle.db, user.id)).toEqual(["member"]);
    const me = await request(app.getHttpServer()).get("/api/auth/me").set("Cookie", cookie);
    expect(me.status).toBe(200);
    const status = await request(app.getHttpServer()).get("/api/me/nick").set("Cookie", cookie);
    expect(status.body.gameNick).toBe("Grimwald");
  });

  it("registro com indicação grava a indicação antes do pedido e publica referral.declared depois do commit (TASK-123, AC#7)", async () => {
    const { user, cookie } = await member("600000000000000996");
    timeline.clear();
    const res = await post(cookie, { nick: "ComIndicacao" });
    expect(res.status).toBe(201);
    const [referrer] = await handle.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.gameNick, REFERRER_NICK));
    const [row] = await handle.db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(row!.referredBy).toBe(referrer!.id);
    expect(timeline.ofAction("referral.declared")).toEqual([expect.objectContaining({ action: "referral.declared", summary: expect.stringContaining("indicado por Indicador") })]);
    expect(timeline.ofAction("account.nick_requested")).toHaveLength(1);
  });

  it("quem precisa de indicação e não manda o indicador: 400 no campo, sem conta nova, pedido nem indicação (TASK-123, AC#1 e AC#3)", async () => {
    const discordId = "600000000000000991";
    const { user, cookie } = await member(discordId);
    timeline.clear();
    const res = await post(cookie, { nick: "SemIndicacao", referrerNick: "" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ field: "referrerNick", message: expect.stringContaining("Diga quem te indicou") });
    expect(res.body.message).toContain("Nada foi registrado");
    expect(await handle.db.select().from(schema.nickRequests).where(eq(schema.nickRequests.userId, user.id))).toEqual([]);
    expect((await handle.db.select().from(schema.users).where(eq(schema.users.id, user.id)))[0]!.referredBy).toBeNull();
    expect(timeline.entries).toEqual([]);
  });

  it("indicador que não é membro ativo: 400 com a mesma frase para inexistente, banido e que saiu (TASK-123, AC#2 e AC#3)", async () => {
    const { user, cookie } = await member("600000000000000992");
    const banned = await member("600000000000000993", "Banidinho");
    await handle.db.update(schema.users).set({ bannedAt: new Date(), banReason: "teste" }).where(eq(schema.users.id, banned.user.id));
    const left = await member("600000000000000994", "Saiu");
    await handle.db.update(schema.users).set({ leftGuildAt: new Date() }).where(eq(schema.users.id, left.user.id));
    const unknown = await post(cookie, { nick: "Fantasma", referrerNick: "NinguemAqui" });
    // Formato impossível de nick também cai no campo de quem indicou, com a mesma frase.
    const badFormat = await post(cookie, { nick: "Fantasma", referrerNick: "a b!" });
    expect(badFormat.status).toBe(400);
    expect(badFormat.body).toMatchObject({ field: "referrerNick", message: unknown.body.message });
    const ofBanned = await post(cookie, { nick: "Fantasma", referrerNick: "Banidinho" });
    const ofLeft = await post(cookie, { nick: "Fantasma", referrerNick: "Saiu" });
    expect([unknown.status, ofBanned.status, ofLeft.status]).toEqual([400, 400, 400]);
    expect(ofBanned.body.message).toBe(unknown.body.message);
    expect(ofLeft.body.message).toBe(unknown.body.message);
    expect(unknown.body.message).toContain("Não achei um membro ativo com esse nick");
    expect(await handle.db.select().from(schema.nickRequests).where(eq(schema.nickRequests.userId, user.id))).toEqual([]);
  });

  it("recusa nick inválido (400), igual ao vigente (409) e outra origem (403)", async () => {
    const { cookie } = await member("600000000000000004", "Kestrel");
    timeline.clear();
    const bad = await post(cookie, { nick: "Kes trel!" });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain("só letras e números");
    expect((await post(cookie, {})).status).toBe(400);
    expect((await post(cookie, { nick: "kestrel" })).status).toBe(409);
    expect((await post(cookie, { nick: "KestrelNovo" }, "https://evil.example")).status).toBe(403);
    const status = await request(app.getHttpServer()).get("/api/me/nick").set("Cookie", cookie);
    expect(status.body.pending).toBeNull();
    expect(timeline.entries).toEqual([]);
  });

  it("hook onRequested recebe pedido criado e corrigido; listener com erro não quebra o pedido (TASK-015)", async () => {
    const events: NickRequestedEvent[] = [];
    const service = app.get(NickRequestService);
    const off = service.onRequested((e) => void events.push(e));
    const offBroken = service.onRequested(() => {
      throw new Error("Discord fora");
    });
    const { cookie } = await member("600000000000015015");
    expect((await post(cookie, { nick: "Gancho" })).status).toBe(201);
    expect((await post(cookie, { nick: "GanchoDois" })).status).toBe(200);
    off();
    offBroken();
    expect(events.map((e) => [e.created, e.request.nick])).toEqual([
      [true, "Gancho"],
      [false, "GanchoDois"],
    ]);
    expect(events[0]!.request.id).toBe(events[1]!.request.id);
  });
});
