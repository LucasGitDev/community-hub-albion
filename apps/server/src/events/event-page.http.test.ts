import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { EVENT_PAGE_NOT_FOUND, type EventDto, type EventPageDto, type Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP da página do evento não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const MISSING = "00000000-0000-4000-8000-000000000000";
const timeline = new FakeTimelinePublisher();

/** Recusa única da página (TASK-110): mesma resposta para id inválido, inexistente e sem acesso. */
const NOT_FOUND_BODY = { statusCode: 404, message: EVENT_PAGE_NOT_FOUND, error: "Not Found" };

describe.skipIf(!baseUrl)("página do evento HTTP (TASK-110)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let caller: string;
  let staff: string;
  let membro: string;
  let semPapel: string;
  let membroId: string;
  let openEvent: EventDto;
  let tankSlot: string;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_page`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");

    caller = await login("750000000000000001", ["member", "caller"]);
    staff = await login("750000000000000005", ["member", "staff"]);
    membro = await login("750000000000000002", ["member"]);
    semPapel = await login("750000000000000003", []);
    membroId = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000002", discordUsername: "membro" })).id;

    const roles = (await http().get("/api/event-roles").set("Cookie", caller)).body.roles as { id: string; name: string }[];
    const template = await send("post", "/api/event-templates", staff, {
      name: "Página",
      minPartySize: 1,
      maxPartySize: null,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 },
      ],
    });
    const created = await send("post", "/api/events", caller, { templateId: template.body.id, name: "Evento da página" });
    openEvent = created.body as EventDto;
    expect((await send("post", `/api/events/${openEvent.id}/transitions/open`, caller)).status).toBe(200);
    tankSlot = openEvent.roles.find((r) => r.name === "Tank")!.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function login(discordId: string, roles: Role[]): Promise<string> {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return `ah_session=${token}`;
  }

  const http = () => request(app.getHttpServer());
  const send = (method: "post" | "patch" | "delete", path: string, cookie: string | null, body: object = {}) => {
    const req = http()[method](path).set("Origin", PUBLIC_URL);
    if (cookie) req.set("Cookie", cookie);
    return req.send(body);
  };
  const page = (cookie: string | null, id: string) => {
    const req = http().get(`/api/events/${id}/page`);
    if (cookie) req.set("Cookie", cookie);
    return req;
  };

  it("AC#1: devolve, numa chamada, o evento, a ocupação, a minha inscrição e a lista, sem cache", async () => {
    await send("post", `/api/events/${openEvent.id}/signups`, membro, { slotId: tankSlot });
    const res = await page(membro, openEvent.id);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.body as EventPageDto;
    expect(body.event.id).toBe(openEvent.id);
    expect(body.event.name).toBe("Evento da página");
    expect(body.occupancy).toEqual([expect.objectContaining({ eventId: openEvent.id, slotId: tankSlot, confirmed: 1, waitlist: 0 })]);
    expect(body.mySignups).toEqual([expect.objectContaining({ eventId: openEvent.id, userId: membroId, slotId: tankSlot, status: "confirmed" })]);
    expect(body.signups).toEqual([expect.objectContaining({ userId: membroId, status: "confirmed" })]);
    expect(body.members.map((m) => m.userId)).toContain(membroId);
  });

  it("o formato bate com a lista: o mesmo evento, a mesma ocupação e a mesma inscrição", async () => {
    const list = (await http().get("/api/events").set("Cookie", membro)).body as { events: EventDto[]; occupancy: unknown[]; mySignups: unknown[] };
    const body = (await page(membro, openEvent.id)).body as EventPageDto;
    expect(body.event).toEqual(list.events.find((e) => e.id === openEvent.id));
    expect(body.occupancy).toEqual(list.occupancy.filter((o) => (o as { eventId: string }).eventId === openEvent.id));
    expect(body.mySignups).toEqual(list.mySignups.filter((s) => (s as { eventId: string }).eventId === openEvent.id));
  });

  it("AC#4: id que não é uuid, evento inexistente e evento sem acesso dão a mesma 404, com o mesmo corpo", async () => {
    const invalid = await page(membro, "nao-e-uuid");
    const missing = await page(membro, MISSING);
    const noAccess = await page(semPapel, openEvent.id);
    for (const res of [invalid, missing, noAccess]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND_BODY);
    }
    expect(invalid.text).toBe(missing.text);
    expect(missing.text).toBe(noAccess.text);
  });

  it("sem sessão a página responde 401, como as outras rotas de evento", async () => {
    expect((await page(null, openEvent.id)).status).toBe(401);
  });

  it("quem edita vê a taxa de aceitar na espera; o membro não vê o campo", async () => {
    const terceiro = await login("750000000000000004", ["member"]);
    // Tank tem uma vaga e já está com o membro: quem entra agora cai na espera.
    expect((await send("post", `/api/events/${openEvent.id}/signups`, terceiro, { slotId: tankSlot })).body.status).toBe("waitlist");
    const callerView = (await page(caller, openEvent.id)).body as EventPageDto;
    const memberView = (await page(membro, openEvent.id)).body as EventPageDto;
    const waiting = callerView.signups.filter((s) => s.status === "waitlist");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.chargeOnAccept).toBe(false);
    expect(memberView.signups.some((s) => "chargeOnAccept" in s)).toBe(false);
  });
});
