import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { CAPABILITIES, CAPABILITY_SETS } from "@albion-hub/shared";
import { createDb, insertLedgerEntry, runMigrations, schema, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de permissão por pessoa não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

/**
 * Permissões gravadas por pessoa, valendo na API (TASK-052.02, Postgres real e HTTP de verdade). Cada teste fala
 * com o número do critério da task. Dev-login concede os papéis pelo mesmo caminho de produção; quando o teste
 * quer uma pessoa com só a marca de papel, apaga as capacidades dela.
 */
describe.skipIf(!baseUrl)("permissões por pessoa valem na API (TASK-052.02)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let timeline: FakeTimelinePublisher;
  let seq = 0;
  const nextDiscordId = () => `9600000000000000${String(++seq).padStart(2, "0")}`;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_capabilities`;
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
    timeline = new FakeTimelinePublisher();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.entries.length = 0;
  });

  /** Sessão via dev-login (papéis pelo caminho de produção); devolve cookie e id interno. */
  async function session(roles: string[] = []) {
    const discordId = nextDiscordId();
    const res = await http().post("/api/auth/dev-login").set("Origin", PUBLIC_URL).send({ discordId, username: `u${discordId.slice(-4)}`, roles });
    expect(res.status).toBe(204);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("ah_session="))!.split(";")[0];
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, discordId));
    return { cookie, id: user!.id };
  }

  /** Substitui o conjunto de capacidades de alguém pela rota de admin (o caminho real). */
  async function setCapabilities(boss: { cookie: string }, userId: string, capabilities: string[]) {
    const res = await http().put(`/api/admin/users/${userId}/capabilities`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ capabilities });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res;
  }

  /** Tira todas as capacidades gravadas da pessoa, mantendo os papéis (a marca fica só para a tela Papéis). */
  async function stripCapabilities(userId: string) {
    await handle.db.delete(schema.userCapabilities).where(eq(schema.userCapabilities.userId, userId));
  }

  const ALL = CAPABILITIES.map((c) => c.name);

  it("AC5: ler e substituir são só de admin; quem tem TODAS as capacidades leva 403, e membro também", async () => {
    const boss = await session(["admin"]);
    const alvo = await session(["staff"]);
    const todas = await session();
    await setCapabilities(boss, todas.id, ALL);
    for (const who of [await session(), await session(["staff"]), todas]) {
      expect((await http().get(`/api/admin/users/${alvo.id}/capabilities`).set("Cookie", who.cookie)).status).toBe(403);
      const put = await http().put(`/api/admin/users/${alvo.id}/capabilities`).set("Cookie", who.cookie).set("Origin", PUBLIC_URL).send({ capabilities: ["members:view"] });
      expect(put.status).toBe(403);
    }
    expect((await http().get("/api/admin/users").set("Cookie", todas.cookie)).status).toBe(403);
    expect((await http().get(`/api/admin/users/${alvo.id}/capabilities`).set("Cookie", boss.cookie)).body.capabilities).toEqual([...CAPABILITY_SETS.staff].sort());
  });

  it("AC5: capacidade desconhecida recusa com 400 dizendo qual, e nada muda; sem sessão, 401", async () => {
    const boss = await session(["admin"]);
    const alvo = await session(["member"]);
    await setCapabilities(boss, alvo.id, ["members:view"]);
    const res = await http().put(`/api/admin/users/${alvo.id}/capabilities`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ capabilities: ["members:view", "inventado:tudo"] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("inventado:tudo");
    expect((await http().get(`/api/admin/users/${alvo.id}/capabilities`).set("Cookie", boss.cookie)).body.capabilities).toEqual(["members:view"]);
    expect((await http().put(`/api/admin/users/${alvo.id}/capabilities`).send({ capabilities: [] })).status).toBe(401);
  });

  it("AC5: alvo sem papel member recebe 409, e usuário inexistente 404", async () => {
    const boss = await session(["admin"]);
    const [semMembro] = await handle.db.insert(schema.users).values({ discordId: nextDiscordId(), discordUsername: "sem-membro" }).returning();
    const res = await http().put(`/api/admin/users/${semMembro!.id}/capabilities`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ capabilities: ["members:view"] });
    expect(res.status).toBe(409);
    expect((await http().put(`/api/admin/users/${crypto.randomUUID()}/capabilities`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ capabilities: [] })).status).toBe(404);
  });

  it("AC4: remover uma permissão vale na requisição seguinte, com a mesma sessão", async () => {
    const boss = await session(["admin"]);
    const pessoa = await session();
    await setCapabilities(boss, pessoa.id, ["members:view"]);
    expect((await http().get("/api/admin/members").set("Cookie", pessoa.cookie)).status).toBe(200);
    await setCapabilities(boss, pessoa.id, []);
    expect((await http().get("/api/admin/members").set("Cookie", pessoa.cookie)).status).toBe(403);
  });

  it("marca sem capacidades é recusada em cada rota do painel que antes exigia o papel (AC3)", async () => {
    const boss = await session(["admin"]);
    const alvo = await session(["member"]);
    const staffMarcada = await session(["staff"]);
    const callerMarcado = await session(["caller"]);
    await stripCapabilities(staffMarcada.id);
    await stripCapabilities(callerMarcado.id);
    const bloqueio = await session(["member"]);
    const rotas: [string, string][] = [
      ["get", "/api/admin/members"],
      ["get", "/api/admin/ledger"],
      ["get", "/api/admin/ledger.csv"],
      ["get", "/api/admin/blacklist"],
      ["get", "/api/admin/users/" + alvo.id + "/capabilities"],
    ];
    for (const who of [staffMarcada, callerMarcado]) {
      for (const [method, path] of rotas) {
        const res = await http()[method as "get"](path).set("Cookie", who.cookie);
        expect(res.status, `${path} para marca sem capacidade`).toBe(403);
      }
      const ban = await http().post(`/api/admin/members/${alvo.id}/ban`).set("Cookie", who.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste de marca" });
      expect(ban.status).toBe(403);
      const evento = await http().post("/api/events").set("Cookie", who.cookie).set("Origin", PUBLIC_URL).send({});
      expect(evento.status).toBe(403);
    }
    // Sanidade: com a capacidade de volta, a mesma rota responde.
    await setCapabilities(boss, staffMarcada.id, ["members:view"]);
    expect((await http().get("/api/admin/members").set("Cookie", staffMarcada.cookie)).status).toBe(200);
    expect(bloqueio.cookie).toBeTruthy();
  });

  it("AC10: cada mudança publica quem mudou, de quem e o que entrou e saiu; salvar sem mudar não publica", async () => {
    const boss = await session(["admin"]);
    const pessoa = await session();
    await setCapabilities(boss, pessoa.id, ["members:view", "wallets:view"]);
    expect(timeline.only("account.capabilities_changed")).toMatchObject({
      summary: expect.stringContaining("Permissões alteradas"),
      actor: { kind: "user", userId: boss.id },
      target: { id: pessoa.id },
      details: [{ name: "Entrou", value: "Ver membros, Ver carteiras" }],
    });
    timeline.entries.length = 0;

    await setCapabilities(boss, pessoa.id, ["wallets:view", "members:view"]);
    expect(timeline.entries).toEqual([]);

    await setCapabilities(boss, pessoa.id, ["wallets:view"]);
    expect(timeline.only("account.capabilities_changed").details).toEqual([{ name: "Saiu", value: "Ver membros" }]);
  });

  it("AC11: abrir saque já pago no jogo exige também pagar saques; só pendente segue com abrir", async () => {
    const boss = await session(["admin"]);
    const abridor = await session();
    const membro = await session();
    await setCapabilities(boss, abridor.id, ["withdrawals:open", "members:view"]);
    const corpo = { userId: membro.id, amount: "10", reason: "pediu no Discord", paidInGame: true };
    const semPagar = await http().post("/api/withdrawals").set("Cookie", abridor.cookie).set("Origin", PUBLIC_URL).send(corpo);
    expect(semPagar.status).toBe(403);
    expect(semPagar.body.message).toMatch(/pagar saques/);

    await setCapabilities(boss, abridor.id, ["withdrawals:open", "withdrawals:pay", "members:view"]);
    const comPagar = await http().post("/api/withdrawals").set("Cookie", abridor.cookie).set("Origin", PUBLIC_URL).send(corpo);
    expect(comPagar.status).not.toBe(403);

    const pendente = await http().post("/api/withdrawals").set("Cookie", abridor.cookie).set("Origin", PUBLIC_URL).send({ ...corpo, paidInGame: false });
    expect(pendente.status).not.toBe(403);
  });

  it("withdrawals:open abre o saque, mas não lê a fila nem o saque de outra pessoa", async () => {
    const boss = await session(["admin"]);
    const abridor = await session();
    const dono = await session();
    await setCapabilities(boss, abridor.id, ["withdrawals:open", "members:view"]);
    await insertLedgerEntry(handle.db, { currency: "silver", userId: dono.id, amount: 1_000n, kind: "adjustment", memo: "saldo para sacar" });
    const aberto = await http()
      .post("/api/withdrawals")
      .set("Cookie", abridor.cookie)
      .set("Origin", PUBLIC_URL)
      .send({ userId: dono.id, amount: "10", reason: "pediu no Discord", paidInGame: false });
    expect(aberto.status).toBe(201);

    const fila = await http().get("/api/withdrawals").set("Cookie", abridor.cookie);
    expect(fila.status).toBe(200);
    expect(fila.body).toEqual({ withdrawals: [], balances: {} });
    expect((await http().get(`/api/withdrawals?userId=${dono.id}`).set("Cookie", abridor.cookie)).status).toBe(403);
    expect((await http().get(`/api/withdrawals/${aberto.body.id}`).set("Cookie", abridor.cookie)).status).toBe(404);

    await setCapabilities(boss, abridor.id, ["withdrawals:approve"]);
    expect((await http().get(`/api/withdrawals/${aberto.body.id}`).set("Cookie", abridor.cookie)).status).toBe(200);
  });

  it("item 10: o extrato da guilda exige wallets:view; withdrawals:open sozinho não basta", async () => {
    const boss = await session(["admin"]);
    const pessoa = await session();
    await setCapabilities(boss, pessoa.id, ["withdrawals:open", "members:view"]);
    expect((await http().get("/api/admin/ledger").set("Cookie", pessoa.cookie)).status).toBe(403);
    expect((await http().get("/api/admin/ledger.csv").set("Cookie", pessoa.cookie)).status).toBe(403);
    await setCapabilities(boss, pessoa.id, ["wallets:view"]);
    expect((await http().get("/api/admin/ledger").set("Cookie", pessoa.cookie)).status).toBe(200);
  });

  it("item 4: PUT recusa capacidade sem a que ela precisa (400 com os rótulos), e aceita o par", async () => {
    const boss = await session(["admin"]);
    const alvo = await session(["member"]);
    const recusa = await http()
      .put(`/api/admin/users/${alvo.id}/capabilities`)
      .set("Cookie", boss.cookie)
      .set("Origin", PUBLIC_URL)
      .send({ capabilities: ["bans:manage"] });
    expect(recusa.status).toBe(400);
    expect(recusa.body.message).toContain('"Banir membros" precisa também de "Ver membros".');
    const aceita = await http()
      .put(`/api/admin/users/${alvo.id}/capabilities`)
      .set("Cookie", boss.cookie)
      .set("Origin", PUBLIC_URL)
      .send({ capabilities: ["bans:manage", "members:view"] });
    expect(aceita.status).toBe(200);
  });

  it("item 2: extrato individual de outra pessoa sem wallets:view traz o saldo, nunca as linhas", async () => {
    const boss = await session(["admin"]);
    const abridor = await session();
    await setCapabilities(boss, abridor.id, ["withdrawals:open", "members:view"]);
    const alvo = await session(["member"]);
    await insertLedgerEntry(handle.db, { currency: "silver", userId: alvo.id, amount: 1_000n, kind: "adjustment", memo: "teste de extrato" });

    const sem = await http().get(`/api/admin/members/${alvo.id}/ledger`).set("Cookie", abridor.cookie);
    expect(sem.status).toBe(200);
    expect(sem.body.entries).toEqual([]);
    expect(sem.body.nextCursor).toBeNull();
    expect(sem.body.entriesHidden).toBe(true);
    expect(sem.body.balance).toHaveProperty("available");

    await setCapabilities(boss, abridor.id, ["wallets:view"]);
    const com = await http().get(`/api/admin/members/${alvo.id}/ledger`).set("Cookie", abridor.cookie);
    expect(com.status).toBe(200);
    expect(com.body.entriesHidden).toBe(false);
    expect(com.body.entries.length).toBeGreaterThan(0);

    // A própria pessoa sempre vê o próprio extrato, com ou sem a capacidade.
    await setCapabilities(boss, alvo.id, []);
    const proprio = await http().get(`/api/admin/members/${alvo.id}/ledger`).set("Cookie", alvo.cookie);
    expect(proprio.status).toBe(200);
    expect(proprio.body.entriesHidden).toBe(false);
  });

  it("AC8 e AC13: quem não é admin não bane nem desbane quem tem capacidade fora do conjunto Caller", async () => {
    const boss = await session(["admin"]);
    const banidor = await session();
    await setCapabilities(boss, banidor.id, ["bans:manage", "members:view"]);
    const protegido = await session();
    await setCapabilities(boss, protegido.id, ["members:view"]);
    const caller = await session(["caller"]);

    const recusado = await http().post(`/api/admin/members/${protegido.id}/ban`).set("Cookie", banidor.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste" });
    expect(recusado.status).toBe(403);
    const admin = await http().post(`/api/admin/members/${protegido.id}/ban`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste" });
    expect(admin.status).toBe(200);

    expect((await http().delete(`/api/admin/members/${protegido.id}/ban`).set("Cookie", banidor.cookie).set("Origin", PUBLIC_URL)).status).toBe(403);
    expect((await http().delete(`/api/admin/members/${protegido.id}/ban`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL)).status).toBe(200);

    // Conjunto Caller não protege: quem bane pode banir quem só é caller.
    const banidoCaller = await http().post(`/api/admin/members/${caller.id}/ban`).set("Cookie", banidor.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste" });
    expect(banidoCaller.status).toBe(200);
  });

  it("item 1: texto do mural de quem não gere a blacklist recebe 403 antes de banir, e a pessoa segue ativa", async () => {
    const boss = await session(["admin"]);
    const banidor = await session();
    await setCapabilities(boss, banidor.id, ["bans:manage", "members:view"]);
    const alvo = await session(["member"]);
    const recusado = await http()
      .post(`/api/admin/members/${alvo.id}/ban`)
      .set("Cookie", banidor.cookie)
      .set("Origin", PUBLIC_URL)
      .send({ reason: "teste", publicText: "texto que não devia entrar" });
    expect(recusado.status).toBe(403);
    expect(recusado.body.message).toMatch(/blacklist/i);
    const [depois] = await handle.db.select().from(schema.users).where(eq(schema.users.id, alvo.id));
    expect(depois!.bannedAt).toBeNull();
  });

  it("item 10: a resposta de banir não traz a blacklist sem blacklist:manage", async () => {
    const boss = await session(["admin"]);
    const banidor = await session();
    await setCapabilities(boss, banidor.id, ["bans:manage", "members:view"]);
    const alvo = await session(["caller"]);
    const semLista = await http().post(`/api/admin/members/${alvo.id}/ban`).set("Cookie", banidor.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste" });
    expect(semLista.status).toBe(200);
    expect(semLista.body.blacklist).toBeNull();
    await http().delete(`/api/admin/members/${alvo.id}/ban`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL);

    const comLista = await http().post(`/api/admin/members/${alvo.id}/ban`).set("Cookie", boss.cookie).set("Origin", PUBLIC_URL).send({ reason: "teste" });
    expect(comLista.status).toBe(200);
    expect(comLista.body.blacklist).toMatchObject({ action: expect.any(String) });
  });

  it("lista de membros traz o alvo protegido, e a tela usa isso no lugar do papel", async () => {
    const boss = await session(["admin"]);
    const comCap = await session();
    await setCapabilities(boss, comCap.id, ["members:edit", "members:view"]);
    const soCaller = await session(["caller"]);
    const res = await http().get("/api/admin/members?pageSize=200").set("Cookie", boss.cookie);
    expect(res.status).toBe(200);
    const byId = new Map((res.body.members as { id: string; protected: boolean }[]).map((m) => [m.id, m.protected]));
    expect(byId.get(comCap.id)).toBe(true);
    expect(byId.get(soCaller.id)).toBe(false);
    expect(byId.get(boss.id)).toBe(true);
  });

  it("TASK-052.03: listas de pessoas trazem as capacidades de cada um, e a marca sai ao ajustar o conjunto", async () => {
    const boss = await session(["admin"]);
    const alvo = await session(["staff"]);
    await setCapabilities(boss, alvo.id, ["members:view"]);
    const users = (await http().get("/api/admin/users").set("Cookie", boss.cookie)).body.users as { id: string; roles: string[]; capabilities: string[] }[];
    const linha = users.find((u) => u.id === alvo.id)!;
    expect(linha.capabilities).toEqual(["members:view"]);
    expect(linha.roles).toEqual(["member"]);
    const [quem] = await handle.db.select().from(schema.users).where(eq(schema.users.id, alvo.id));
    const membros = (await http().get("/api/admin/members").query({ search: quem!.discordUsername }).set("Cookie", boss.cookie)).body.members as { id: string; capabilities: string[] }[];
    expect(membros.find((m) => m.id === alvo.id)!.capabilities).toEqual(["members:view"]);
  });
});
