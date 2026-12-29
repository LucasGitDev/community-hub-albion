import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, runMigrations, saveEventTemplate, listEventRoles, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { MAX_EVENT_ROLE_BUTTONS, type EventDto, type Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: as rotas de roles do evento não podem pular o teste HTTP");

const PUBLIC_URL = "http://localhost:3000";
const MISSING = "00000000-0000-4000-8000-000000000000";
const timeline = new FakeTimelinePublisher();

/**
 * Rotas de roles do evento já criado (TASK-092, ME6): `POST /:id/roles`, `PATCH /:id/roles/:slotId` e
 * `DELETE /:id/roles/:slotId`. Mesma permissão de "Mudar vagas": dono do evento e staff passam; outro
 * caller e membro levam 403; sem sessão, 401. Recusas são 409 com a frase do serviço, 404 para role de
 * outro evento ou já tirada, e 400 para corpo inválido. Template e outro evento não mudam.
 */
describe.skipIf(!baseUrl)("roles do evento HTTP (TASK-092, Postgres real)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let staff: string;
  let caller: string;
  let otherCaller: string;
  let member: string;
  let templateId: string;
  let scoutId: string;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_role_edit_http`;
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
      login("742200000000000001", ["member", "staff"]),
      login("742200000000000002", ["member", "caller"]),
      login("742200000000000003", ["member", "caller"]),
      login("742200000000000004", ["member"]),
    ]);
    const roles = await listEventRoles(handle.db);
    scoutId = roles.find((r) => r.name === "Scout")!.id;
    const saved = await saveEventTemplate(handle.db, {
      name: "Template HTTP das roles",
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
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `r${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return `ah_session=${token}`;
  }

  const http = () => request(app.getHttpServer());
  const send = (method: "post" | "patch" | "delete", path: string, cookie: string | null, body?: object, origin = PUBLIC_URL) => {
    const req = http()[method](path).set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return body === undefined ? req : req.send(body);
  };

  /** Evento novo do caller, aberto, com Tank e Healer de 1 vaga cada. */
  async function openEvent(): Promise<EventDto> {
    const created = await send("post", "/api/events", caller, { templateId, name: `Roles ${++seq}` });
    expect(created.status).toBe(201);
    const event = created.body as EventDto;
    expect((await send("post", `/api/events/${event.id}/transitions/open`, caller)).status).toBe(200);
    return (await http().get(`/api/events/${event.id}`).set("Cookie", caller)).body as EventDto;
  }

  const roleId = (event: EventDto, name: string) => event.roles.find((r) => r.name === name)!.id;
  const addPath = (id: string) => `/api/events/${id}/roles`;
  const renamePath = (id: string, slotId: string) => `/api/events/${id}/roles/${slotId}`;

  it("o dono adiciona uma role com nome livre e recebe o evento com a role no fim", async () => {
    timeline.clear();
    const event = await openEvent();
    const res = await send("post", addPath(event.id), caller, { name: "Escudo", slots: 2, buffunfaValue: "30" });
    expect(res.status).toBe(200);
    expect((res.body as EventDto).roles.map((r) => r.name)).toEqual(["Tank", "Healer", "Escudo"]);
    expect(timeline.only("event.role_added")).toMatchObject({ recordId: event.id, actor: { kind: "user" } });
  });

  it("a staff adiciona do catálogo e o nome do catálogo vai para o evento", async () => {
    const event = await openEvent();
    const res = await send("post", addPath(event.id), staff, { roleId: scoutId, slots: 1 });
    expect(res.status).toBe(200);
    expect((res.body as EventDto).roles.at(-1)).toMatchObject({ roleId: scoutId, name: "Scout", buffunfaValue: "0" });
  });

  it("nome repetido, sem diferença de caixa, é 409 com a frase", async () => {
    const event = await openEvent();
    const res = await send("post", addPath(event.id), caller, { name: " tank ", slots: 1 });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Já existe uma role "tank" neste evento. Escolha outro nome.');
  });

  it("corpo que pede catálogo e nome ao mesmo tempo, ou nenhum dos dois, é 400", async () => {
    const event = await openEvent();
    expect((await send("post", addPath(event.id), caller, { roleId: scoutId, name: "Dois", slots: 1 })).status).toBe(400);
    expect((await send("post", addPath(event.id), caller, { slots: 1 })).status).toBe(400);
    expect((await send("post", addPath(event.id), caller, { name: "Prêmio", slots: 1, buffunfaValue: String(10_001) })).status).toBe(400);
  });

  it("chegar ao limite de botões do embed é 409 com a frase do limite", async () => {
    const event = await openEvent();
    for (let i = event.roles.length; i < MAX_EVENT_ROLE_BUTTONS; i += 1) {
      expect((await send("post", addPath(event.id), caller, { name: `Extra ${i}`, slots: 1 })).status).toBe(200);
    }
    const res = await send("post", addPath(event.id), caller, { name: "Demais", slots: 1 });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain(String(MAX_EVENT_ROLE_BUTTONS));
  });

  it("o dono renomeia e a staff também; o nome novo chega ao evento", async () => {
    const event = await openEvent();
    const res = await send("patch", renamePath(event.id, roleId(event, "Tank")), staff, { name: "Escudeiro" });
    expect(res.status).toBe(200);
    expect((res.body as EventDto).roles.map((r) => r.name)).toEqual(["Escudeiro", "Healer"]);
    expect(timeline.only("event.role_renamed")).toMatchObject({ recordId: event.id });
  });

  it("remover com inscrito é 409 dizendo quantas pessoas mover", async () => {
    const event = await openEvent();
    const who = await login(`742200000000${String(++seq).padStart(6, "0")}`, ["member"]);
    expect((await send("post", `/api/events/${event.id}/signups`, who, { slotId: roleId(event, "Tank") })).status).toBe(200);
    const res = await send("delete", renamePath(event.id, roleId(event, "Tank")), caller);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Há 1 pessoa em Tank. Mova essa pessoa para outra role antes de remover.");
  });

  it("remover vazia tira a role da lista e a última não sai", async () => {
    const event = await openEvent();
    const res = await send("delete", renamePath(event.id, roleId(event, "Healer")), caller);
    expect(res.status).toBe(200);
    expect((res.body as EventDto).roles.map((r) => r.name)).toEqual(["Tank"]);
    const last = await send("delete", renamePath(event.id, roleId(event, "Tank")), caller);
    expect(last.status).toBe(409);
    expect(last.body.message).toContain("pelo menos uma role");
  });

  it("role tirada ou de outro evento é 404 para renomear e para remover", async () => {
    const a = await openEvent();
    const b = await openEvent();
    expect((await send("patch", renamePath(a.id, roleId(b, "Tank")), caller, { name: "X" })).status).toBe(404);
    expect((await send("delete", renamePath(a.id, roleId(b, "Tank")), caller)).status).toBe(404);
    expect((await send("delete", renamePath(a.id, roleId(a, "Healer")), caller)).status).toBe(200);
    expect((await send("delete", renamePath(a.id, roleId(a, "Healer")), caller)).status).toBe(404);
    expect((await send("patch", renamePath(a.id, MISSING), caller, { name: "X" })).status).toBe(404);
  });

  it("membro e outro caller levam 403; sem sessão leva 401", async () => {
    const event = await openEvent();
    const slot = roleId(event, "Tank");
    expect((await send("post", addPath(event.id), otherCaller, { name: "Nao", slots: 1 })).status).toBe(403);
    expect((await send("patch", renamePath(event.id, slot), member, { name: "Nao" })).status).toBe(403);
    expect((await send("delete", renamePath(event.id, slot), otherCaller)).status).toBe(403);
    expect((await send("post", addPath(event.id), null, { name: "Nao", slots: 1 })).status).toBe(401);
    expect((await send("delete", renamePath(event.id, slot), null)).status).toBe(401);
  });

  it("evento finalizado recusa com a frase, em adicionar, renomear e remover", async () => {
    const event = await openEvent();
    await send("post", `/api/events/${event.id}/transitions/start`, caller);
    await send("post", `/api/events/${event.id}/transitions/finish`, caller);
    const add = await send("post", addPath(event.id), caller, { name: "Tarde", slots: 1 });
    expect(add.status).toBe(409);
    expect(add.body.message).toMatch(/^O evento está .+: as roles não mudam mais\.$/);
    expect((await send("patch", renamePath(event.id, roleId(event, "Tank")), caller, { name: "X" })).status).toBe(409);
    expect((await send("delete", renamePath(event.id, roleId(event, "Tank")), caller)).status).toBe(409);
  });
});
