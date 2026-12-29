import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { banUser, createDb, hashSessionToken, listRoles, runMigrations, schema, unbanUser, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { DISCORD_OAUTH_CLIENT, type DiscordOAuthClient, type DiscordUser } from "./discord-oauth.client.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de auth não podem ser pulados");

const GUILD_ID = "123456789012345678";
const PUBLIC_URL = "http://localhost:3000";
const MEMBER: DiscordUser = { id: "300000000000000001", username: "membro", globalName: "Membro Um", avatar: "abc" };
const OUTSIDER: DiscordUser = { id: "300000000000000002", username: "forasteiro", globalName: null, avatar: null };
const ADMIN: DiscordUser = { id: "300000000000000003", username: "chefe", globalName: null, avatar: null };

/** Discord falso: `code` = id do usuário; só MEMBER e ADMIN estão na guild. */
class FakeDiscord implements DiscordOAuthClient {
  calls: string[] = [];
  failExchange = false;
  async exchangeCode(code: string, redirectUri: string) {
    this.calls.push(`exchange:${code}:${redirectUri}`);
    if (this.failExchange) throw new Error("HTTP 400");
    return `token-${code}`;
  }
  async getUser(accessToken: string) {
    const id = accessToken.replace("token-", "");
    return [MEMBER, OUTSIDER, ADMIN].find((u) => u.id === id)!;
  }
  async isGuildMember(accessToken: string, guildId: string) {
    return guildId === GUILD_ID && accessToken !== `token-${OUTSIDER.id}`;
  }
}

/** Banco próprio deste arquivo: os testes do @albion-hub/db recriam o schema do banco base em paralelo. */
function isolatedUrl(url: string) {
  const parsed = new URL(url);
  const name = `${parsed.pathname.slice(1)}_server_auth`;
  const target = new URL(url);
  target.pathname = `/${name}`;
  return { name, url: target.toString() };
}

describe.skipIf(!baseUrl)("auth Discord OAuth HTTP (TASK-008, Postgres real + Discord falso)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  const discord = new FakeDiscord();

  beforeAll(async () => {
    const target = isolatedUrl(baseUrl!);
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${target.name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${target.name}"`));
    await admin.close();
    await runMigrations(target.url);
    handle = createDb(target.url);

    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID,
      DATABASE_URL: target.url,
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      PUBLIC_URL,
      SESSION_TTL_DAYS: "30",
      BOOTSTRAP_ADMIN_DISCORD_IDS: ADMIN.id,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] })
      .overrideProvider(DISCORD_OAUTH_CLIENT)
      .useValue(discord)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    // Servidor escutando uma vez: supertest não sobe/derruba um listener por request (evita "socket hang up" intermitente).
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    discord.calls = [];
    discord.failExchange = false;
  });

  const http = () => request(app.getHttpServer());
  const setCookies = (res: request.Response): string[] => {
    const raw = res.headers["set-cookie"] as unknown;
    return Array.isArray(raw) ? (raw as string[]) : [];
  };
  const cookieValue = (res: request.Response, name: string) => {
    const line = setCookies(res).find((c) => c.startsWith(`${name}=`));
    return line?.slice(name.length + 1).split(";")[0];
  };

  /** Faz o vai-e-volta: /discord → callback com o state do cookie. */
  async function login(code: string, extra: { state?: string; query?: string } = {}) {
    const start = await http().get("/api/auth/discord");
    const state = cookieValue(start, "ah_oauth_state")!;
    const qs = extra.query ?? `code=${code}&state=${extra.state ?? state}`;
    return { start, state, callback: await http().get(`/api/auth/discord/callback?${qs}`).set("Cookie", `ah_oauth_state=${state}`) };
  }

  const sessionCount = async (discordId: string) => {
    const rows = await handle.db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .where(eq(schema.users.discordId, discordId));
    return rows.length;
  };

  it("GET /api/auth/discord redireciona ao Discord com state e grava cookie httpOnly do state (AC#4)", async () => {
    const { start, state } = await login(MEMBER.id);
    expect(start.status).toBe(302);
    const location = new URL(start.headers.location as string);
    expect(location.origin).toBe("https://discord.com");
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}/api/auth/discord/callback`);
    expect(location.searchParams.get("scope")).toBe("identify guilds.members.read");
    const stateCookie = setCookies(start).find((c) => c.startsWith("ah_oauth_state="))!;
    expect(stateCookie).toMatch(/HttpOnly/);
    expect(stateCookie).toMatch(/SameSite=Lax/);
    expect(stateCookie).toMatch(/Path=\/api\/auth\/discord/);
  });

  it("membro da guild conclui login, recebe sessão em cookie httpOnly e vira member (AC#1, AC#4)", async () => {
    const { callback } = await login(MEMBER.id);
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe("/carteira");
    const cookie = setCookies(callback).find((c) => c.startsWith("ah_session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/); // NODE_ENV=test; produção coberto em domain/auth.test.ts
    expect(cookie).toMatch(/Max-Age=2592000/);
    // state é de uso único: cookie apagado no callback
    expect(setCookies(callback).some((c) => c.startsWith("ah_oauth_state=;"))).toBe(true);
    expect(discord.calls).toEqual([`exchange:${MEMBER.id}:${PUBLIC_URL}/api/auth/discord/callback`]);

    const token = cookieValue(callback, "ah_session")!;
    const [session] = await handle.db.select().from(schema.sessions).where(eq(schema.sessions.tokenHash, hashSessionToken(token)));
    expect(session).toBeDefined();

    const me = await http().get("/api/auth/me").set("Cookie", `ah_session=${token}`);
    expect(me.status).toBe(200);
    expect(me.headers["cache-control"]).toBe("no-store");
    expect(me.body).toEqual({
      capabilities: [],
      user: { id: session!.userId, discordId: MEMBER.id, username: "membro", displayName: "Membro Um", avatar: "abc" },
      roles: ["member"],
    });
  });

  it("não membro é recusado com código nao-membro (mensagem PT-BR na SPA) e não ganha usuário nem sessão (AC#2)", async () => {
    const { callback } = await login(OUTSIDER.id);
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe("/entrar?erro=nao-membro");
    expect(setCookies(callback).some((c) => c.startsWith("ah_session="))).toBe(false);
    expect(await handle.db.select().from(schema.users).where(eq(schema.users.discordId, OUTSIDER.id))).toHaveLength(0);
  });

  it("banido é recusado no login com código banido e não ganha sessão nova (TASK-050)", async () => {
    const primeiro = await login(MEMBER.id);
    expect(primeiro.callback.headers.location).toBe("/carteira");
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, MEMBER.id));
    const [staffer] = await handle.db.insert(schema.users).values({ discordId: "990000000000000001", discordUsername: "staffer-ban" }).returning();
    expect((await banUser(handle.db, { userId: user!.id, actorId: staffer!.id, reason: "roubou o loot do split" })).ok).toBe(true);

    const { callback } = await login(MEMBER.id);
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe("/entrar?erro=banido");
    expect(setCookies(callback).some((c) => c.startsWith("ah_session="))).toBe(false);
    expect(await handle.db.select().from(schema.sessions).where(eq(schema.sessions.userId, user!.id))).toHaveLength(0);

    // Desbanido, entra de novo pelo caminho normal.
    expect((await unbanUser(handle.db, user!.id)).ok).toBe(true);
    expect((await login(MEMBER.id)).callback.headers.location).toBe("/carteira");
  });

  it("state divergente ou ausente é recusado sem chamar o Discord (AC#4)", async () => {
    const mismatch = await login(MEMBER.id, { state: "outro-state" });
    expect(mismatch.callback.headers.location).toBe("/entrar?erro=oauth");
    const noCookie = await http().get(`/api/auth/discord/callback?code=${MEMBER.id}&state=${mismatch.state}`);
    expect(noCookie.headers.location).toBe("/entrar?erro=oauth");
    expect(setCookies(noCookie).some((c) => c.startsWith("ah_session="))).toBe(false);
    expect(discord.calls).toEqual([]);
  });

  it("usuário que cancela no Discord volta com código cancelado; falha do Discord vira oauth", async () => {
    const denied = await login(MEMBER.id, { query: "" });
    const cancel = await http()
      .get(`/api/auth/discord/callback?error=access_denied&state=${denied.state}`)
      .set("Cookie", `ah_oauth_state=${denied.state}`);
    expect(cancel.headers.location).toBe("/entrar?erro=cancelado");

    const noCode = await login(MEMBER.id, { query: "" });
    const missing = await http().get(`/api/auth/discord/callback?state=${noCode.state}`).set("Cookie", `ah_oauth_state=${noCode.state}`);
    expect(missing.headers.location).toBe("/entrar?erro=oauth");

    discord.failExchange = true;
    const { callback } = await login(MEMBER.id);
    expect(callback.headers.location).toBe("/entrar?erro=oauth");
    expect(setCookies(callback).some((c) => c.startsWith("ah_session="))).toBe(false);
  });

  it("id em BOOTSTRAP_ADMIN_DISCORD_IDS ganha member e admin; relogin não duplica papéis e troca a sessão", async () => {
    const first = await login(ADMIN.id);
    const token = cookieValue(first.callback, "ah_session")!;
    const again = await http()
      .get(`/api/auth/discord/callback?code=${ADMIN.id}&state=${first.state}`)
      .set("Cookie", `ah_oauth_state=${first.state}; ah_session=${token}`);
    expect(again.headers.location).toBe("/carteira");
    expect(cookieValue(again, "ah_session")).not.toBe(token);
    expect((await http().get("/api/auth/me").set("Cookie", `ah_session=${token}`)).status).toBe(401);
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, ADMIN.id));
    expect(await listRoles(handle.db, user!.id)).toEqual(["member", "admin"]);
    expect(await sessionCount(ADMIN.id)).toBe(1);
  });

  it("GET /api/auth/me responde 401 sem cookie ou com token inválido", async () => {
    expect((await http().get("/api/auth/me")).status).toBe(401);
    const invalid = await http().get("/api/auth/me").set("Cookie", "ah_session=inventado");
    expect(invalid.status).toBe(401);
    expect(invalid.body.message).toBe("Sessão inválida ou expirada. Entre de novo.");
  });

  // TASK-041: o perfil (/perfil) monta nick, conta do Discord e papéis a partir daqui. O dono sai
  // sempre da sessão: nada que o cliente mande (query, corpo ou header) pode apontar pra outro usuário.
  it("GET /api/auth/me ignora usuário vindo do cliente e responde sempre o dono da sessão", async () => {
    const admin = await login(ADMIN.id);
    const { callback } = await login(MEMBER.id);
    const token = cookieValue(callback, "ah_session")!;
    const [other] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, ADMIN.id));
    expect(cookieValue(admin.callback, "ah_session")).toBeDefined();

    const me = await http()
      .get(`/api/auth/me?userId=${other!.id}&discordId=${ADMIN.id}`)
      .set("Cookie", `ah_session=${token}`)
      .set("x-user-id", other!.id);
    expect(me.status).toBe(200);
    expect(me.body.user.discordId).toBe(MEMBER.id);
    expect(me.body.user.id).not.toBe(other!.id);
    expect(me.body.roles).toEqual(["member"]);
  });

  it("logout do mesmo site revoga a sessão e limpa o cookie; me vira 401 (AC#3)", async () => {
    const { callback } = await login(MEMBER.id);
    const token = cookieValue(callback, "ah_session")!;
    const logout = await http().post("/api/auth/logout").set("Cookie", `ah_session=${token}`).set("Origin", PUBLIC_URL);
    expect(logout.status).toBe(204);
    expect(setCookies(logout).some((c) => c.startsWith("ah_session=;") && /Path=\//.test(c))).toBe(true);
    expect((await http().get("/api/auth/me").set("Cookie", `ah_session=${token}`)).status).toBe(401);
    const [row] = await handle.db.select().from(schema.sessions).where(eq(schema.sessions.tokenHash, hashSessionToken(token)));
    expect(row).toBeUndefined();

    const fetchMeta = await http().post("/api/auth/logout").set("Sec-Fetch-Site", "same-origin");
    expect(fetchMeta.status).toBe(204);
  });

  it("logout de outra origem (CSRF) é recusado com 403 e a sessão continua válida (AC#4)", async () => {
    const { callback } = await login(MEMBER.id);
    const token = cookieValue(callback, "ah_session")!;
    const crossSite = await http().post("/api/auth/logout").set("Cookie", `ah_session=${token}`).set("Sec-Fetch-Site", "cross-site").set("Origin", "https://evil.example");
    expect(crossSite.status).toBe(403);
    const foreignOrigin = await http().post("/api/auth/logout").set("Cookie", `ah_session=${token}`).set("Origin", "https://evil.example");
    expect(foreignOrigin.status).toBe(403);
    const noHeaders = await http().post("/api/auth/logout").set("Cookie", `ah_session=${token}`);
    expect(noHeaders.status).toBe(403);
    expect((await http().get("/api/auth/me").set("Cookie", `ah_session=${token}`)).status).toBe(200);
  });

  describe("RBAC na API (TASK-009)", () => {
    it("rota protegida responde 401 sem sessão e com sessão inválida (AC#2)", async () => {
      expect((await http().get("/api/roles")).status).toBe(401);
      expect((await http().get("/api/roles").set("Cookie", "ah_session=token-inventado")).status).toBe(401);
    });

    it("member sem permissão recebe 403 (AC#2)", async () => {
      const { callback } = await login(MEMBER.id);
      const response = await http().get("/api/roles").set("Cookie", `ah_session=${cookieValue(callback, "ah_session")}`);
      expect(response.status).toBe(403);
      expect(response.body.message).toBe("Você não tem permissão para esta ação.");
    });

    it("admin com permissão recebe 200 com o catálogo de papéis", async () => {
      const { callback } = await login(ADMIN.id);
      const response = await http().get("/api/roles").set("Cookie", `ah_session=${cookieValue(callback, "ah_session")}`);
      expect(response.status).toBe(200);
      expect(response.body.roles.map((r: { id: string }) => r.id)).toEqual(["member", "caller", "staff", "admin"]);
    });
  });
  describe("destino depois do login (TASK-110)", () => {
    const EVENT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const PAGE = `/eventos/${EVENT_ID}`;
    /** Caminhos que não podem virar redirecionamento. Cada um cai no padrão, sem erro. */
    const MALICIOUS = [
      `https://evil.example/eventos/${EVENT_ID}`,
      `//evil.example/eventos/${EVENT_ID}`,
      `/\\evil.example/eventos/${EVENT_ID}`,
      `%2F%2Fevil.example/eventos/${EVENT_ID}`,
      `${PAGE}?x=1`,
      `${PAGE}#x`,
      `${PAGE}/`,
      "/eventos/nao-e-uuid",
      "/staff/eventos",
      "/carteira",
    ];

    const destinationCookie = (res: request.Response) => cookieValue(res, "ah_login_destino");

    it("AC#3: /discord com voltar válido grava o destino em cookie httpOnly do mesmo prazo do state", async () => {
      const start = await http().get(`/api/auth/discord?voltar=${encodeURIComponent(PAGE)}`);
      const line = setCookies(start).find((c) => c.startsWith("ah_login_destino="))!;
      expect(line).toMatch(/HttpOnly/);
      expect(line).toMatch(/SameSite=Lax/);
      expect(line).toMatch(/Path=\/api\/auth\/discord/);
      expect(line).toMatch(/Max-Age=600/);
      expect(decodeURIComponent(destinationCookie(start)!)).toBe(PAGE);
    });

    it("AC#3: o callback com state válido leva ao evento e apaga o cookie do destino", async () => {
      const start = await http().get(`/api/auth/discord?voltar=${encodeURIComponent(PAGE)}`);
      const state = cookieValue(start, "ah_oauth_state")!;
      const destino = destinationCookie(start)!;
      const callback = await http().get(`/api/auth/discord/callback?code=${MEMBER.id}&state=${state}`).set("Cookie", `ah_oauth_state=${state}; ah_login_destino=${destino}`);
      expect(callback.status).toBe(302);
      expect(callback.headers.location).toBe(PAGE);
      expect(setCookies(callback).some((c) => c.startsWith("ah_login_destino=;"))).toBe(true);
    });

    it("sem destino o login continua indo para a carteira", async () => {
      const { callback } = await login(MEMBER.id);
      expect(callback.headers.location).toBe("/carteira");
    });

    it("AC#3: destinos maliciosos não viram cookie e o login vai para a carteira, sem erro", async () => {
      for (const value of MALICIOUS) {
        const start = await http().get(`/api/auth/discord?voltar=${encodeURIComponent(value)}`);
        expect(start.status).toBe(302);
        // Sem destino válido, o cookie não é gravado: só vai um Set-Cookie que o apaga.
        const destinos = setCookies(start).filter((c) => c.startsWith("ah_login_destino="));
        expect(destinos.every((c) => c.startsWith("ah_login_destino=;"))).toBe(true);
      }
    });

    it("AC#3: um cookie de destino malicioso, mesmo com state válido, é ignorado no callback", async () => {
      for (const value of MALICIOUS) {
        const start = await http().get("/api/auth/discord");
        const state = cookieValue(start, "ah_oauth_state")!;
        const callback = await http()
          .get(`/api/auth/discord/callback?code=${MEMBER.id}&state=${state}`)
          .set("Cookie", `ah_oauth_state=${state}; ah_login_destino=${encodeURIComponent(value)}`);
        expect(callback.status).toBe(302);
        expect(callback.headers.location).toBe("/carteira");
      }
    });

    it("state inválido: o destino não é usado e o cookie é apagado mesmo assim", async () => {
      const start = await http().get(`/api/auth/discord?voltar=${encodeURIComponent(PAGE)}`);
      const state = cookieValue(start, "ah_oauth_state")!;
      const destino = destinationCookie(start)!;
      const callback = await http().get(`/api/auth/discord/callback?code=${MEMBER.id}&state=forjado`).set("Cookie", `ah_oauth_state=${state}; ah_login_destino=${destino}`);
      expect(callback.headers.location).toBe("/entrar?erro=oauth");
      expect(setCookies(callback).some((c) => c.startsWith("ah_login_destino=;"))).toBe(true);
    });

    it("login recusado (não é membro) segue como hoje e ainda apaga o destino", async () => {
      const start = await http().get(`/api/auth/discord?voltar=${encodeURIComponent(PAGE)}`);
      const state = cookieValue(start, "ah_oauth_state")!;
      const destino = destinationCookie(start)!;
      const callback = await http().get(`/api/auth/discord/callback?code=${OUTSIDER.id}&state=${state}`).set("Cookie", `ah_oauth_state=${state}; ah_login_destino=${destino}`);
      expect(callback.headers.location).toBe("/entrar?erro=nao-membro");
      expect(setCookies(callback).some((c) => c.startsWith("ah_login_destino=;"))).toBe(true);
    });
  });
});

