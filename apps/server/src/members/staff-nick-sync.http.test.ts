import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { banUser, createDb, createSession, grantRole, listNickSyncFailuresOfUser, recordNickSyncFailure, requestNick, runMigrations, setGameNick, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de não aplicado no Discord não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const UUID_AUSENTE = "00000000-0000-4000-8000-000000000000";

/**
 * Rotas de não aplicado no Discord (TASK-106), por papel. Bot desligado: a lista abre e a nova tentativa responde 503
 * com frase clara. O caminho com o serviço real (bot ligado) fica com o teste de fiação e com o teste do serviço.
 */
describe.skipIf(!baseUrl)("não aplicado no Discord, HTTP por papel (TASK-106)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  const timeline = new FakeTimelinePublisher();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_nick_sync_http`;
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function login(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `h${discordId.slice(-3)}`, displayName: `Nome ${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { user, cookie: `ah_session=${token}` };
  }

  const http = () => request(app.getHttpServer());
  const listar = (cookie: string | null) => {
    const req = http().get("/api/staff/nick-sync-failures");
    if (cookie) req.set("Cookie", cookie);
    return req;
  };
  const tentar = (cookie: string | null, userId: string, origin: string | null = PUBLIC_URL) => {
    const req = http().post(`/api/staff/nick-sync-failures/${userId}/retry`);
    if (origin) req.set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return req.send({});
  };

  it("membro e caller não leem nem tentam de novo (403)", async () => {
    const membro = await login("8100000000000000001", ["member"]);
    const caller = await login("8100000000000000002", ["caller"]);
    expect((await listar(membro.cookie)).status).toBe(403);
    expect((await listar(caller.cookie)).status).toBe(403);
    expect((await tentar(membro.cookie, membro.user.id)).status).toBe(403);
    expect((await tentar(caller.cookie, caller.user.id)).status).toBe(403);
  });

  it("sem sessão, a lista e a tentativa recusam (401 ou 403, nunca 200)", async () => {
    expect((await listar(null)).status).not.toBe(200);
    expect((await tentar(null, UUID_AUSENTE)).status).not.toBe(200);
  });

  it("staff lê a lista agrupada por pessoa, com o nick vigente e o motivo em português", async () => {
    const staff = await login("8100000000000000101", ["staff"]);
    const pessoa = await login("8100000000000000102", []);
    await setGameNick(handle.db, pessoa.user.id, "Vigente");
    const { request: pedido } = await requestNick(handle.db, pessoa.user.id, "Pedido");
    await recordNickSyncFailure(handle.db, { userId: pessoa.user.id, action: "nickname", requestId: pedido.id, reason: "bot_permission" });
    await recordNickSyncFailure(handle.db, { userId: pessoa.user.id, action: "member_role", requestId: pedido.id, reason: "timeout" });

    const res = await listar(staff.cookie);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const people = res.body.people as { userId: string; gameNick: string | null; items: { action: string; reason: string; reasonMessage: string; attempts: number }[] }[];
    const achada = people.find((p) => p.userId === pessoa.user.id);
    expect(achada).toMatchObject({ gameNick: "Vigente" });
    expect(achada?.items.map((i) => i.action)).toEqual(["nickname", "member_role"]);
    expect(achada?.items[0]).toMatchObject({ reason: "bot_permission", attempts: 1 });
    expect(achada?.items[0]?.reasonMessage).toMatch(/Gerenciar Apelidos/);
    expect(JSON.stringify(res.body)).not.toMatch(/DISCORD_|GUILD_ID/);
  });

  it("admin também lê a fila de não aplicado (mesma permissão de decidir nick)", async () => {
    const admin = await login("8100000000000000103", ["admin"]);
    expect((await listar(admin.cookie)).status).toBe(200);
  });

  it("tentar de novo sem Origin confiável é recusado pelo SameOriginGuard (403)", async () => {
    const staff = await login("8100000000000000104", ["staff"]);
    expect((await tentar(staff.cookie, UUID_AUSENTE, "http://evil.example")).status).toBe(403);
  });

  it("id que não é UUID vira 400 em português", async () => {
    const staff = await login("8100000000000000105", ["staff"]);
    const res = await tentar(staff.cookie, "nao-e-uuid");
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Membro inválido/);
  });

  it("bot desligado: a nova tentativa responde 503 com frase clara, e a lista continua aberta", async () => {
    const staff = await login("8100000000000000106", ["staff"]);
    const res = await tentar(staff.cookie, UUID_AUSENTE);
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/O bot está desligado/);
    expect((await listar(staff.cookie)).status).toBe(200);
  });

  it("banido sai da lista da staff sem ser apagado da tabela", async () => {
    const staff = await login("8100000000000000107", ["staff"]);
    const banido = await login("8100000000000000108", []);
    const { request: pedido } = await requestNick(handle.db, banido.user.id, "Sumido");
    await recordNickSyncFailure(handle.db, { userId: banido.user.id, action: "member_role", requestId: pedido.id, reason: "other" });
    await banUser(handle.db, { userId: banido.user.id, actorId: staff.user.id, reason: "motivo do teste" });
    const res = await listar(staff.cookie);
    expect((res.body.people as { userId: string }[]).some((p) => p.userId === banido.user.id)).toBe(false);
    expect(await listNickSyncFailuresOfUser(handle.db, banido.user.id)).toHaveLength(1);
  });
});
