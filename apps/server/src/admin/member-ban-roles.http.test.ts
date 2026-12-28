import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, runMigrations, schema, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import type { DiscordGuildGateway } from "../bot/discord-guild.gateway.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de cargos do banimento não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

/**
 * Banimento com o Discord falso ligado à aplicação de verdade (TASK-113): a rota chama o serviço, o serviço
 * fala com o gateway, o banco guarda o estado e a timeline recebe o resultado. Sem isto, o contrato
 * que a tela consome só seria testado com o bot desligado.
 */
describe.skipIf(!baseUrl)("banimento com remoção de cargos pela API (TASK-113)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let timeline: FakeTimelinePublisher;
  const http = () => request(app.getHttpServer());
  /** Estado do Discord falso: cargos do membro e o que cada chamada deve fazer. */
  const discord = {
    roles: [] as { id: string; name: string; position: number; managed: boolean }[],
    removed: [] as string[],
    failRemove: new Map<string, number>(),
    readError: null as unknown,
  };
  const gateway: DiscordGuildGateway = {
    setNickname: vi.fn(async () => {}),
    addRole: vi.fn(async () => {}),
    async removeRole(_discordId, roleId) {
      const code = discord.failRemove.get(roleId);
      if (code) throw Object.assign(new Error("Missing Permissions"), { code });
      discord.roles = discord.roles.filter((r) => r.id !== roleId);
      discord.removed.push(roleId);
    },
    async readMemberRoles() {
      if (discord.readError) throw discord.readError;
      return { isOwner: false, botCanManageRoles: true, botTopPosition: 10, roles: discord.roles };
    },
  };

  beforeAll(async () => {
    discord.roles = [];
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_ban_roles_http`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline, discordGuild: gateway })] }).compile();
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
  const ban = (cookie: string, id: string, reason: string) => http().post(`/api/admin/members/${id}/ban`).set("Cookie", cookie).set("Origin", PUBLIC_URL).send({ reason });
  const retry = (cookie: string, id: string) => http().post(`/api/admin/members/${id}/ban/roles/retry`).set("Cookie", cookie).set("Origin", PUBLIC_URL);
  const unban = (cookie: string, id: string) => http().delete(`/api/admin/members/${id}/ban`).set("Cookie", cookie).set("Origin", PUBLIC_URL);

  const MEMBRO = { id: "r-membro", name: "Membro", position: 3, managed: false };
  const DIRETORIA = { id: "r-diretoria", name: "Diretoria", position: 9, managed: false };
  const IMPULSIONADOR = { id: "r-boost", name: "Impulsionador", position: 1, managed: true };

  it("banir responde o resumo: cargos tirados e o de integração que ficou, com motivo", async () => {
    const boss = await session("810000000000000001", "chefe-r", ["admin"]);
    const alvo = await session("810000000000000002", "alvo-r");
    discord.roles = [MEMBRO, DIRETORIA, IMPULSIONADOR];
    discord.removed = [];
    discord.failRemove.clear();
    discord.readError = null;

    const res = await ban(boss.cookie, alvo.id, "roubou o loot do split");
    expect(res.status).toBe(200);
    expect(res.body.ban).toMatchObject({ banReason: "roubou o loot do split" });
    expect(res.body.roleRemoval).toMatchObject({ outcome: "completed" });
    expect(res.body.roleRemoval.roles).toEqual(
      expect.arrayContaining([
        { roleId: "r-diretoria", name: "Diretoria", status: "removed", reason: null },
        { roleId: "r-membro", name: "Membro", status: "removed", reason: null },
        { roleId: "r-boost", name: "Impulsionador", status: "not_removed", reason: expect.stringContaining("integração") },
      ]),
    );
    expect(discord.removed.sort()).toEqual(["r-diretoria", "r-membro"]);
    // Duas linhas (ajuste 1): a do banimento sai no commit; a dos cargos sai quando a passada termina.
    expect(timeline.only("account.banned").details).toEqual([
      { name: "Motivo", value: "roubou o loot do split" },
      { name: "Sessões revogadas", value: expect.any(String) },
    ]);
    await vi.waitFor(() => expect(timeline.ofAction("account.ban_roles_removed")).toHaveLength(1));
    expect(timeline.only("account.ban_roles_removed").details).toEqual(expect.arrayContaining([{ name: "Cargos removidos", value: "Diretoria, Membro" }]));
  });

  it("cargo que falhou fica como não removido; a nova tentativa, com o Discord arrumado, tira e o desbanir devolve a lista", async () => {
    const boss = await session("810000000000000011", "chefe-r2", ["admin"]);
    const alvo = await session("810000000000000012", "alvo-r2");
    discord.roles = [MEMBRO, DIRETORIA];
    discord.removed = [];
    discord.failRemove.set("r-membro", 50013);

    const first = await ban(boss.cookie, alvo.id, "fraude no split da raid");
    expect(first.status).toBe(200);
    expect(first.body.roleRemoval.roles.find((r: { name: string }) => r.name === "Membro")).toMatchObject({ status: "not_removed" });

    discord.failRemove.clear();
    const again = await retry(boss.cookie, alvo.id);
    expect(again.status).toBe(200);
    expect(again.body.roleRemoval.roles.find((r: { name: string }) => r.name === "Membro")).toMatchObject({ status: "removed" });

    const back = await unban(boss.cookie, alvo.id);
    expect(back.status).toBe(200);
    expect(back.body.removedRoles.map((r: { name: string }) => r.name).sort()).toEqual(["Diretoria", "Membro"]);
    // Desbanir não devolve cargo: nenhuma adição de cargo chegou ao Discord nesta aplicação.
    expect(gateway.addRole).not.toHaveBeenCalled();
  });

  it("a lista de membros traz os cargos do banimento vigente e o estado de cada um; desbanido não tem mais", async () => {
    const boss = await session("810000000000000041", "chefe-r5", ["admin"]);
    const alvo = await session("810000000000000042", "alvo-r5");
    discord.roles = [MEMBRO, DIRETORIA, IMPULSIONADOR];
    discord.removed = [];
    discord.failRemove.set("r-membro", 50013);
    discord.readError = null;
    await ban(boss.cookie, alvo.id, "consulta da lista de cargos");

    const listed = await http().get("/api/admin/members?search=alvo-r5").set("Cookie", boss.cookie);
    expect(listed.status).toBe(200);
    const member = listed.body.members.find((m: { id: string }) => m.id === alvo.id);
    expect(member.ban.roles).toEqual(
      expect.arrayContaining([
        { roleId: "r-diretoria", name: "Diretoria", status: "removed", reason: null },
        { roleId: "r-membro", name: "Membro", status: "not_removed", reason: expect.stringContaining("permissão") },
        { roleId: "r-boost", name: "Impulsionador", status: "not_removed", reason: expect.stringContaining("integração") },
      ]),
    );

    discord.failRemove.clear();
    await unban(boss.cookie, alvo.id);
    const after = await http().get("/api/admin/members?search=alvo-r5").set("Cookie", boss.cookie);
    expect(after.body.members.find((m: { id: string }) => m.id === alvo.id).ban).toBeNull();
  });

  it("fora do servidor: o banimento vale e a resposta diz 'fora do servidor'", async () => {
    const boss = await session("810000000000000021", "chefe-r3", ["admin"]);
    const alvo = await session("810000000000000022", "alvo-r3");
    discord.readError = Object.assign(new Error("Unknown Member"), { code: 10007 });

    const res = await ban(boss.cookie, alvo.id, "saiu e voltou a fraudar");
    discord.readError = null;
    expect(res.status).toBe(200);
    expect(res.body.roleRemoval).toMatchObject({ outcome: "not_in_guild", roles: [] });
    expect(res.body.roleRemoval.message).toContain("Fora do servidor");
    const [row] = await handle.db.select({ bannedAt: schema.users.bannedAt }).from(schema.users).where(eq(schema.users.id, alvo.id));
    expect(row!.bannedAt).not.toBeNull();
  });

  it("nova tentativa: quem não está banido recebe recusa em português; staff não mexe em admin", async () => {
    const boss = await session("810000000000000031", "chefe-r4", ["admin"]);
    const staffer = await session("810000000000000032", "staff-r4", ["staff"]);
    const membro = await session("810000000000000033", "membro-r4");
    const outroAdmin = await session("810000000000000034", "admin-r4", ["admin"]);

    const naoBanido = await retry(boss.cookie, membro.id);
    expect(naoBanido.status).toBe(409);
    expect(naoBanido.body.message).toContain("não está banido");

    await ban(boss.cookie, outroAdmin.id, "teste de hierarquia com admin");
    expect((await retry(staffer.cookie, outroAdmin.id)).status).toBe(403);
    expect((await retry(membro.cookie, outroAdmin.id)).status).toBe(403);
  });
});
