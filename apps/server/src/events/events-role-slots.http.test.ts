import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, runMigrations, saveEventTemplate, listEventRoles, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto, Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP das vagas da role não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const MISSING = "00000000-0000-4000-8000-000000000000";
const timeline = new FakeTimelinePublisher();

/**
 * `PATCH /api/events/:id/roles/:slotId/slots` (TASK-091, AC#1, AC#2, AC#6, AC#9). Mesma permissão da
 * taxa: `update` em `Event` com a condição de dono. Recusas são 409 com a frase do serviço, 404 para
 * role de outro evento e 400 para corpo inválido.
 */
describe.skipIf(!baseUrl)("vagas da role HTTP (TASK-091, Postgres real)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let staff: string;
  let caller: string;
  let otherCaller: string;
  let member: string;
  let callerId: string;
  let templateId: string;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_role_slots_http`;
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
    [staff, caller, otherCaller, member] = await Promise.all([
      login("741000000000000001", ["member", "staff"]),
      login("741000000000000002", ["member", "caller"]),
      login("741000000000000003", ["member", "caller"]),
      login("741000000000000004", ["member"]),
    ]);
    callerId = (await upsertUserByDiscordId(handle.db, { discordId: "741000000000000002", discordUsername: "u002" })).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template HTTP das vagas",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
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

  const http = () => request(app.getHttpServer());
  const send = (method: "post" | "patch", path: string, cookie: string | null, body: object = {}, origin = PUBLIC_URL) => {
    const req = http()[method](path).set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return req.send(body);
  };

  /** Evento novo do caller, já aberto, com Tank com 1 vaga, e a role Tank do próprio evento. */
  async function openEvent(): Promise<{ id: string; tank: string; healer: string }> {
    const created = await send("post", "/api/events", caller, { templateId, name: `Vagas ${++seq}` });
    expect(created.status).toBe(201);
    const event = created.body as EventDto;
    expect((await send("post", `/api/events/${event.id}/transitions/open`, caller)).status).toBe(200);
    return { id: event.id, tank: event.roles.find((r) => r.name === "Tank")!.id, healer: event.roles.find((r) => r.name === "Healer")!.id };
  }

  const patchSlots = (eventId: string, slotId: string, cookie: string | null, body: object = { slots: 2 }) => send("patch", `/api/events/${eventId}/roles/${slotId}/slots`, cookie, body);

  const newMember = async () => {
    const discordId = `74100000000000${String(++seq).padStart(4, "0")}`;
    return login(discordId, ["member"]);
  };

  it("o dono do evento aumenta as vagas e recebe o evento com o número novo", async () => {
    timeline.clear();
    const { id, tank } = await openEvent();
    const res = await patchSlots(id, tank, caller, { slots: 3 });
    expect(res.status).toBe(200);
    expect((res.body as EventDto).roles.find((r) => r.id === tank)?.slots).toBe(3);
    expect(timeline.only("event.role_slots_changed")).toMatchObject({ recordId: id, actor: { kind: "user", userId: callerId } });
  });

  it("a staff também muda as vagas de um evento que não é dela", async () => {
    const { id, tank } = await openEvent();
    expect((await patchSlots(id, tank, staff, { slots: 2 })).status).toBe(200);
  });

  it("quem não é dono (mesmo caller) leva 403, e membro comum também", async () => {
    const { id, tank } = await openEvent();
    expect((await patchSlots(id, tank, otherCaller)).status).toBe(403);
    expect((await patchSlots(id, tank, member)).status).toBe(403);
  });

  it("sem sessão leva 401", async () => {
    const { id, tank } = await openEvent();
    expect((await patchSlots(id, tank, null)).status).toBe(401);
  });

  it("role de outro evento e id de role inválido são 404", async () => {
    const a = await openEvent();
    const b = await openEvent();
    expect((await patchSlots(a.id, b.tank, caller)).status).toBe(404);
    expect((await patchSlots(a.id, "nao-e-uuid", caller)).status).toBe(404);
    expect((await patchSlots(MISSING, a.tank, caller)).status).toBe(404);
  });

  it.each([
    ["zero", { slots: 0 }],
    ["fracionado", { slots: 2.5 }],
    ["texto", { slots: "3" }],
    ["sem campo", {}],
    ["acima do teto", { slots: 301 }],
  ])("corpo inválido (%s) é 400", async (_nome, body) => {
    const { id, tank } = await openEvent();
    expect((await patchSlots(id, tank, caller, body)).status).toBe(400);
  });

  it("reduzir abaixo dos confirmados é 409 com a frase que diz quantos saem antes, e nada muda", async () => {
    const { id, tank } = await openEvent();
    expect((await patchSlots(id, tank, caller, { slots: 3 })).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await send("post", `/api/events/${id}/signups`, await newMember(), { slotId: tank })).status).toBe(200);

    const res = await patchSlots(id, tank, caller, { slots: 1 });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Não dá para reduzir para 1: há 2 confirmados em Tank. Tire 1 antes.");
    expect((await http().get(`/api/events/${id}`).set("Cookie", caller)).body.roles.find((r: { id: string }) => r.id === tank).slots).toBe(3);
  });

  it("evento finalizado e arquivado recusam com 409 e a frase do estado", async () => {
    const finished = await openEvent();
    for (const step of ["start", "finish"]) expect((await send("post", `/api/events/${finished.id}/transitions/${step}`, caller)).status).toBe(200);
    const res = await patchSlots(finished.id, finished.tank, caller);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("O evento está finalizado: as vagas não mudam mais.");

    expect((await send("post", `/api/events/${finished.id}/transitions/archive`, caller)).status).toBe(200);
    const archived = await patchSlots(finished.id, finished.tank, caller);
    expect(archived.status).toBe(409);
    expect(archived.body.message).toBe("Evento arquivado não pode mais ser editado.");
  });

  it("evento cancelado recusa com 409", async () => {
    const created = await send("post", "/api/events", caller, { templateId, name: `Cancelado ${++seq}` });
    const event = created.body as EventDto;
    expect((await send("post", `/api/events/${event.id}/transitions/cancel`, caller, { reason: null })).status).toBe(200);
    const res = await patchSlots(event.id, event.roles[0]!.id, caller);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("O evento está cancelado: as vagas não mudam mais.");
  });
});
