import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, runMigrations, schema, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste da marca sem capacidade não pode ser pulado");

const PUBLIC_URL = "http://localhost:3000";

/** Rotas que saem do escopo: sessão (logout, login) e a manutenção, que não passa pela sessão. */
const SKIPPED = /\/(auth|maintenance)(\/|$)/;

/**
 * Marca sem capacidade não dá nada a mais (TASK-052.02, AC3): para **toda** rota registrada, quem tem só a marca de
 * staff ou de caller recebe a mesma resposta que um membro comum. A rota não precisa saber qual papel tem: se algum
 * caminho ainda decidir por papel, este teste acusa a rota pelo nome.
 */
describe.skipIf(!baseUrl)("marca de papel sem capacidade responde como membro (TASK-052.02, AC3)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_marca`;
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
      AUTH_DEV_LOGIN: "true",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline: new FakeTimelinePublisher() })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  let seq = 0;
  /** Sessão de dev-login com o papel dado e, se `semCapacidade`, sem nenhuma capacidade gravada. */
  async function session(roles: string[], semCapacidade = false) {
    const discordId = `9700000000000000${String(++seq).padStart(2, "0")}`;
    const res = await http().post("/api/auth/dev-login").set("Origin", PUBLIC_URL).send({ discordId, username: `m${seq}`, roles });
    expect(res.status).toBe(204);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("ah_session="))!.split(";")[0];
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, discordId));
    if (semCapacidade) await handle.db.delete(schema.userCapabilities).where(eq(schema.userCapabilities.userId, user!.id));
    return cookie;
  }

  /** Rotas registradas no Express, com `:param` trocado por um id que não existe. */
  function routes(): { method: string; path: string }[] {
    const stack = (app.getHttpAdapter().getInstance() as unknown as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } }).router.stack;
    const out: { method: string; path: string }[] = [];
    for (const layer of stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
        if (SKIPPED.test(layer.route.path)) continue;
        out.push({ method, path: layer.route.path.replace(/:[A-Za-z]+/g, "00000000-0000-4000-8000-000000000000") });
      }
    }
    return out;
  }

  it("cada rota responde para staff e caller sem capacidade igual ao membro comum", async () => {
    const membro = await session(["member"]);
    const staff = await session(["staff"], true);
    const caller = await session(["caller"], true);
    const lista = routes();
    expect(lista.length).toBeGreaterThan(60);
    const divergentes: string[] = [];
    for (const { method, path } of lista) {
      for (const marca of [staff, caller]) {
        const base = await (http() as unknown as Record<string, (p: string) => request.Test>)[method]!(path).set("Cookie", membro).set("Origin", PUBLIC_URL).send({});
        const comMarca = await (http() as unknown as Record<string, (p: string) => request.Test>)[method]!(path).set("Cookie", marca).set("Origin", PUBLIC_URL).send({});
        if (base.status !== comMarca.status) divergentes.push(`${method.toUpperCase()} ${path}: membro ${base.status}, marca ${comMarca.status}`);
      }
    }
    expect(divergentes).toEqual([]);
  }, 180_000);
});
