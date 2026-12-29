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
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da blacklist não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const NOTA_SECRETA = "NOTA-SECRETA-114-01";

/**
 * Blacklist pela API (TASK-114.01): permissão por papel, recusas com nome e id, hierarquia de tirar, e a nota
 * interna que não vaza para a timeline nem para quem não pode ler a lista.
 */
describe.skipIf(!baseUrl)("blacklist de pessoas pela API (TASK-114.01)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let timeline: FakeTimelinePublisher;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_blacklist`;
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

  async function session(discordId: string, username: string, roles: string[] = []) {
    const res = await http().post("/api/auth/dev-login").set("Origin", PUBLIC_URL).send({ discordId, username, roles });
    expect(res.status).toBe(204);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("ah_session="))!.split(";")[0];
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, discordId));
    return { cookie, id: user!.id };
  }

  const list = (cookie: string, query = "") => http().get(`/api/admin/blacklist${query}`).set("Cookie", cookie);
  const create = (cookie: string, body: object) => http().post("/api/admin/blacklist").set("Cookie", cookie).set("Origin", PUBLIC_URL).send(body);
  const edit = (cookie: string, id: string, body: object) => http().patch(`/api/admin/blacklist/${id}`).set("Cookie", cookie).set("Origin", PUBLIC_URL).send(body);
  const remove = (cookie: string, id: string) => http().delete(`/api/admin/blacklist/${id}`).set("Cookie", cookie).set("Origin", PUBLIC_URL);
  const ban = (cookie: string, userId: string, body: object) => http().post(`/api/admin/members/${userId}/ban`).set("Cookie", cookie).set("Origin", PUBLIC_URL).send(body);
  const unban = (cookie: string, userId: string) => http().delete(`/api/admin/members/${userId}/ban`).set("Cookie", cookie).set("Origin", PUBLIC_URL);

  const oneEntry = (identifiers: object[], extra: object = {}) => ({ displayName: "Golpista", identifiers, ...extra });

  it("sem sessão 401; member e caller 403 em tudo; staff e admin leem e escrevem", async () => {
    const member = await session("800000000000000001", "bl-member");
    const caller = await session("800000000000000002", "bl-caller", ["caller"]);
    const staff = await session("800000000000000003", "bl-staff", ["staff"]);
    const admin = await session("800000000000000004", "bl-admin", ["admin"]);
    expect((await http().get("/api/admin/blacklist")).status).toBe(401);
    for (const who of [member, caller]) {
      expect((await list(who.cookie)).status).toBe(403);
      expect((await create(who.cookie, oneEntry([{ kind: "game_nick", value: "X" }]))).status).toBe(403);
    }
    for (const who of [staff, admin]) {
      expect((await list(who.cookie)).status).toBe(200);
      const made = await create(who.cookie, oneEntry([{ kind: "game_nick", value: `Papel${who.id.slice(0, 6)}` }]));
      expect(made.status).toBe(201);
    }
  });

  it("cadastro exige nome e identificador; conflito diz em qual entrada já está (nome e id)", async () => {
    const staff = await session("800000000000000010", "bl-staff-2", ["staff"]);
    expect((await create(staff.cookie, { displayName: "Sem id", identifiers: [] })).status).toBe(400);
    expect((await create(staff.cookie, { identifiers: [{ kind: "game_nick", value: "Y" }] })).status).toBe(400);
    const first = await create(staff.cookie, oneEntry([{ kind: "player_id", value: "albion-http-1" }], { displayName: "Primeira" }));
    expect(first.status).toBe(201);
    const clash = await create(staff.cookie, oneEntry([{ kind: "player_id", value: "albion-http-1" }], { displayName: "Segunda" }));
    expect(clash.status).toBe(409);
    expect(clash.body.message).toContain("Primeira");
    expect(clash.body.message).not.toContain(first.body.entry.id);
    expect(clash.body.conflicts[0].entry.id).toBe(first.body.entry.id);
    expect(clash.body.conflicts).toEqual([expect.objectContaining({ kind: "player_id", entry: { id: first.body.entry.id, displayName: "Primeira" } })]);
  });

  it("nota interna sai para quem lê a blacklist, e a edição mostra só que a nota mudou", async () => {
    const staff = await session("800000000000000020", "bl-staff-3", ["staff"]);
    const made = await create(staff.cookie, oneEntry([{ kind: "game_nick", value: "NotaHttp" }], { internalNote: NOTA_SECRETA, publicText: "Cuidado" }));
    expect(made.status).toBe(201);
    expect(made.body.entry.internalNote).toBe(NOTA_SECRETA);
    const id = made.body.entry.id as string;
    const changed = await edit(staff.cookie, id, { internalNote: `${NOTA_SECRETA} mudou` });
    expect(changed.status).toBe(200);
    const search = await list(staff.cookie, "?q=notahttp");
    expect(search.body.entries.map((e: { id: string }) => e.id)).toContain(id);
    const entries = timeline.entries.filter((e) => e.recordId === id);
    expect(entries.map((e) => e.action)).toEqual(["blacklist.added", "blacklist.edited"]);
    expect(JSON.stringify(entries)).not.toContain(NOTA_SECRETA);
    const edited = timeline.entries.find((e) => e.action === "blacklist.edited" && e.recordId === id);
    expect(edited?.details).toEqual([{ name: "Nota interna", value: "nota interna alterada" }]);
  });

  it("editar: nunca fica sem identificador; entrada tirada não edita e tirar de novo é recusado", async () => {
    const staff = await session("800000000000000030", "bl-staff-4", ["staff"]);
    const made = await create(staff.cookie, oneEntry([{ kind: "game_nick", value: "Editavel Http" }]));
    const id = made.body.entry.id as string;
    const onlyIdentifier = made.body.entry.identifiers[0].id as string;
    expect((await edit(staff.cookie, id, { removeIdentifierIds: [onlyIdentifier] })).status).toBe(400);
    const ok = await edit(staff.cookie, id, { displayName: "Editavel Dois", addIdentifiers: [{ kind: "discord_id", value: "800000000000009999" }] });
    expect(ok.status).toBe(200);
    expect(ok.body.entry.displayName).toBe("Editavel Dois");
    expect((await remove(staff.cookie, id)).status).toBe(200);
    expect((await edit(staff.cookie, id, { displayName: "nada" })).status).toBe(409);
    expect((await remove(staff.cookie, id)).status).toBe(409);
    const tirada = await list(staff.cookie, `?q=editavel&status=removed`);
    expect(tirada.body.entries.map((e: { id: string }) => e.id)).toContain(id);
  });

  it("banir pela API cria a entrada, com o motivo na nota e o mural só quando o campo vem; o timeline não leva a nota", async () => {
    const admin = await session("800000000000000040", "bl-admin-2", ["admin"]);
    const alvo = await session("800000000000000041", "bl-alvo-1");
    await handle.db.execute(sql`update users set game_nick = 'AlvoHttpBan', albion_player_id = 'albion-http-ban-1' where id = ${alvo.id}`);
    const res = await ban(admin.cookie, alvo.id, { reason: "golpe com o split", publicText: "Não negocie com esta pessoa" });
    expect(res.status).toBe(200);
    expect(res.body.blacklist).toMatchObject({ action: "created", displayName: "AlvoHttpBan" });
    const [entry] = await handle.db.select().from(schema.blacklistEntries).where(eq(schema.blacklistEntries.id, res.body.blacklist.entryId));
    expect(entry).toMatchObject({ origin: "ban", publicText: "Não negocie com esta pessoa", linkedUserId: alvo.id });
    expect(entry!.internalNote).toContain("golpe com o split");
    expect(timeline.entries.find((e) => e.action === "blacklist.ban_created" && e.recordId === res.body.blacklist.entryId)).toBeDefined();
    // A timeline da blacklist nunca leva a nota. (O `account.banned` de antes já mostra o motivo; isso não muda aqui.)
    const linhasDaBlacklist = timeline.entries.filter((e) => e.action.startsWith("blacklist."));
    expect(JSON.stringify(linhasDaBlacklist)).not.toContain("golpe com o split");

    const semTexto = await session("800000000000000042", "bl-alvo-2");
    const sem = await ban(admin.cookie, semTexto.id, { reason: "sem mural" });
    expect(sem.status).toBe(200);
    const [semEntry] = await handle.db.select().from(schema.blacklistEntries).where(eq(schema.blacklistEntries.id, sem.body.blacklist.entryId));
    expect(semEntry!.publicText).toBeNull();
  });

  it("tirar: entrada de banimento com a pessoa ainda banida é 409; staff não tira a de staff", async () => {
    const admin = await session("800000000000000050", "bl-admin-3", ["admin"]);
    const staffAlvo = await session("800000000000000051", "bl-staff-alvo", ["staff"]);
    const staff = await session("800000000000000052", "bl-staff-5", ["staff"]);
    const ban1 = await ban(admin.cookie, staffAlvo.id, { reason: "staff que caiu" });
    expect(ban1.status).toBe(200);
    const entryId = ban1.body.blacklist.entryId as string;
    expect((await remove(admin.cookie, entryId)).status).toBe(409);
    expect((await remove(staff.cookie, entryId)).status).toBe(403);
    expect((await unban(admin.cookie, staffAlvo.id)).status).toBe(200);
    // O desbanimento já tirou a entrada dele: tirar de novo é "já foi tirada", não uma nova recusa de hierarquia.
    expect((await remove(staff.cookie, entryId)).status).toBe(409);
    expect(timeline.entries.find((e) => e.action === "blacklist.removed" && e.recordId === entryId)?.details).toEqual([{ name: "Motivo", value: "desbanimento" }]);
  });

  it("desbanir tira a entrada criada pelo banimento e a timeline registra a tirada", async () => {
    const admin = await session("800000000000000060", "bl-admin-4", ["admin"]);
    const alvo = await session("800000000000000061", "bl-alvo-3");
    const res = await ban(admin.cookie, alvo.id, { reason: "vai voltar" });
    const entryId = res.body.blacklist.entryId as string;
    expect((await unban(admin.cookie, alvo.id)).status).toBe(200);
    const [entry] = await handle.db.select().from(schema.blacklistEntries).where(eq(schema.blacklistEntries.id, entryId));
    expect(entry).toMatchObject({ active: false });
    expect(entry!.removedByUserId).toBe(admin.id);
  });

  it("GET um: 404 quando não existe; 400 para id que não é uuid", async () => {
    const staff = await session("800000000000000070", "bl-staff-6", ["staff"]);
    expect((await http().get("/api/admin/blacklist/00000000-0000-4000-8000-000000000000").set("Cookie", staff.cookie)).status).toBe(404);
    expect((await http().get("/api/admin/blacklist/nao-uuid").set("Cookie", staff.cookie)).status).toBe(400);
  });

  it("entrada vinculada a staff: staff recebe 403 com frase clara ao editar a nota e ao tirar; admin pode", async () => {
    const admin = await session("800000000000000030", "bl-admin-hier", ["admin"]);
    const staffOther = await session("800000000000000031", "bl-staff-hier", ["staff"]);
    const linked = await session("800000000000000032", "bl-linked-hier", ["staff"]);
    const made = await create(admin.cookie, oneEntry([{ kind: "player_id", value: "albion-http-hier" }], { displayName: "De staff", internalNote: "nota" }));
    expect(made.status).toBe(201);
    await handle.db.execute(sql`update blacklist_entries set linked_user_id = ${linked.id} where id = ${made.body.entry.id}`);
    const id = made.body.entry.id as string;
    const byStaff = await edit(staffOther.cookie, id, { internalNote: "apagada" });
    expect(byStaff.status).toBe(403);
    expect(byStaff.body.message).toContain("Só um admin");
    expect((await remove(staffOther.cookie, id)).status).toBe(403);
    expect((await edit(admin.cookie, id, { internalNote: "nota do admin" })).status).toBe(200);
  });

  it("situação do mural: staff e admin leem; member e caller recebem 403; com o bot desligado sai off com o motivo, e não cai em :id", async () => {
    const member = await session("800000000000000011", "bl-mural-member");
    const caller = await session("800000000000000012", "bl-mural-caller", ["caller"]);
    const staff = await session("800000000000000013", "bl-mural-staff", ["staff"]);
    const admin = await session("800000000000000014", "bl-mural-admin", ["admin"]);
    expect((await http().get("/api/admin/blacklist/mural")).status).toBe(401);
    for (const who of [member, caller]) {
      expect((await http().get("/api/admin/blacklist/mural").set("Cookie", who.cookie)).status).toBe(403);
    }
    for (const who of [staff, admin]) {
      const res = await http().get("/api/admin/blacklist/mural").set("Cookie", who.cookie);
      expect(res.status).toBe(200);
      expect(res.body.mural).toMatchObject({ state: "off", reason: expect.stringContaining("bot") });
    }
  });
});
