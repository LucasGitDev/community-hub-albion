import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeMemberNotifier } from "./fake-member-notifier.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da rota de avisos não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

/**
 * `GET/PUT /api/me/notifications` (TASK-109, decisão 4). Só a própria pessoa: a rota não recebe id de usuário, então
 * a preferência de outra conta não é alcançável. Gravação com SameOriginGuard e sessão obrigatória.
 */
describe.skipIf(!baseUrl)("preferência de avisos no privado (TASK-109)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_my_notifications`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, memberNotifier: new FakeMemberNotifier() })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function member() {
    const discordId = `9720000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `avisos${seq}` });
    await grantRole(handle.db, user.id, "member");
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { id: user.id, cookie: `ah_session=${token}` };
  }

  const get = (cookie?: string) => {
    const r = request(app.getHttpServer()).get("/api/me/notifications");
    return cookie ? r.set("Cookie", cookie) : r;
  };
  const put = (cookie: string, body: unknown, origin: string = PUBLIC_URL) =>
    request(app.getHttpServer()).put("/api/me/notifications").set("Cookie", cookie).set("Origin", origin).send(body as object);

  it("nasce ligado; desliga e liga de volta; a resposta já traz o valor gravado", async () => {
    const a = await member();
    expect((await get(a.cookie).expect(200)).body).toEqual({ dmNoticesEnabled: true });
    expect((await put(a.cookie, { dmNoticesEnabled: false }).expect(200)).body).toEqual({ dmNoticesEnabled: false });
    expect((await get(a.cookie).expect(200)).body).toEqual({ dmNoticesEnabled: false });
    expect((await put(a.cookie, { dmNoticesEnabled: true }).expect(200)).body).toEqual({ dmNoticesEnabled: true });
  });

  it("sem sessão responde 401 e não grava", async () => {
    await get().expect(401);
    await request(app.getHttpServer()).put("/api/me/notifications").set("Origin", PUBLIC_URL).send({ dmNoticesEnabled: false }).expect(401);
  });

  it("corpo inválido e origem de outro site são recusados, e a preferência não muda", async () => {
    const a = await member();
    await put(a.cookie, { dmNoticesEnabled: "não" }).expect(400);
    await put(a.cookie, {}).expect(400);
    await put(a.cookie, { dmNoticesEnabled: false }, "https://outro.exemplo").expect(403);
    expect((await get(a.cookie).expect(200)).body).toEqual({ dmNoticesEnabled: true });
  });

  it("a preferência de um membro não muda a de outro (a rota não tem id de usuário)", async () => {
    const a = await member();
    const b = await member();
    await put(a.cookie, { dmNoticesEnabled: false }).expect(200);
    expect((await get(b.cookie).expect(200)).body).toEqual({ dmNoticesEnabled: true });
    // Mandar um id no corpo não muda nada: o zod descarta o que não é do schema e quem grava é a sessão.
    await put(b.cookie, { dmNoticesEnabled: true, userId: a.id }).expect(200);
    expect((await get(a.cookie).expect(200)).body).toEqual({ dmNoticesEnabled: false });
  });
});
