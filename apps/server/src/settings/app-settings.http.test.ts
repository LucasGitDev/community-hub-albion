import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { CAPABILITIES } from "@albion-hub/shared";
import { createDb, replaceCapabilities, runMigrations, schema, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import type { SettingItemInspection } from "../domain/app-setting-check.js";
import type { SettingsCatalog } from "./settings-discord.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { AppSettingsService } from "./app-settings.service.js";
import type { SettingsDiscord } from "./settings-discord.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de configurações não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const STAFF = "423456789012345678";
const TIMELINE = "823456789012345678";
const PUBLIC_TEXT = "923456789012345678";
const NINETEEN = "1234567890123456789";
const VOICE = "623456789012345678";
const ROLE = "323456789012345678";
const EVERYONE_ROLE = "113456789012345678";
const ADMIN_ROLE = "313456789012345679";
const GUILD = "123456789012345678";

/** Discord de mentira: cada id responde o que o bot veria (TASK-122, item 7). */
const ITEMS: Record<string, SettingItemInspection> = {
  [STAFF]: { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: false },
  [TIMELINE]: { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: false },
  [PUBLIC_TEXT]: { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: true },
  [NINETEEN]: { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: false },
  [VOICE]: { kind: "voice_channel", botCanView: true },
  [ROLE]: { kind: "role", everyone: false, managed: false, administrator: false, aboveBot: false },
  [EVERYONE_ROLE]: { kind: "role", everyone: true, managed: false, administrator: false, aboveBot: false },
  [ADMIN_ROLE]: { kind: "role", everyone: false, managed: false, administrator: true, aboveBot: false },
};
const CATALOG: SettingsCatalog = {
  textChannels: [{ id: STAFF, name: "staff" }],
  voiceChannels: [{ id: VOICE, name: "Aguardando Evento" }],
  categories: [],
  roles: [{ id: ROLE, name: "Membro" }],
  emojis: [],
};

function fakeDiscord(state: { available: boolean }): SettingsDiscord {
  return {
    catalog: async () => (state.available ? CATALOG : null),
    inspect: async (id) => (state.available ? (ITEMS[id] ?? null) : undefined),
  };
}

/**
 * Configurações de funcionamento na API (TASK-122, Postgres real e HTTP de verdade). Cada teste fala com o número
 * do critério da task. Dev-login concede os papéis pelo mesmo caminho de produção.
 */
describe.skipIf(!baseUrl)("configurações no banco, só admin (TASK-122)", () => {
  let handle: DbHandle;
  let target: string;
  let timeline: FakeTimelinePublisher;
  let discordState: { available: boolean };
  let app: INestApplication;
  let seq = 0;
  const nextDiscordId = () => `9700000000000000${String(++seq).padStart(2, "0")}`;
  const http = () => request(app.getHttpServer());

  /** Sobe a aplicação com um conjunto de envs (semente). Reiniciar = chamar de novo com outras envs. */
  async function boot(extraEnv: Record<string, string | undefined> = {}): Promise<void> {
    if (app) await app.close();
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: GUILD,
      DATABASE_URL: target,
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      PUBLIC_URL,
      AUTH_DEV_LOGIN: "true",
      ...extraEnv,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(parsed.env, { bot: false, timeline, settingsDiscord: fakeDiscord(discordState) })],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    const name = `${url.pathname.slice(1)}_settings`;
    url.pathname = `/${name}`;
    target = url.toString();
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target);
    handle = createDb(target);
    timeline = new FakeTimelinePublisher();
    discordState = { available: true };
    await boot();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.entries.length = 0;
    discordState.available = true;
  });

  /** Sessão via dev-login; devolve cookie e id interno. */
  async function session(roles: string[] = []) {
    const discordId = nextDiscordId();
    const res = await http().post("/api/auth/dev-login").set("Origin", PUBLIC_URL).send({ discordId, username: `u${discordId.slice(-4)}`, roles });
    expect(res.status).toBe(204);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("ah_session="))!.split(";")[0];
    const [user] = await handle.db.select().from(schema.users).where(eq(schema.users.discordId, discordId));
    return { cookie, id: user!.id };
  }

  const put = (key: string, value: string | null, cookie: string) =>
    http().put(`/api/admin/settings/${key}`).set("Origin", PUBLIC_URL).set("Cookie", cookie).send({ value });

  describe("acesso (TASK-122, item 4)", () => {
    it("admin lê e grava", async () => {
      const admin = await session(["member", "admin"]);
      expect((await http().get("/api/admin/settings").set("Cookie", admin.cookie)).status).toBe(200);
      expect((await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, admin.cookie)).status).toBe(200);
    });

    it("membro sem papel de admin recebe 403 na leitura e na gravação", async () => {
      const member = await session(["member"]);
      expect((await http().get("/api/admin/settings").set("Cookie", member.cookie)).status).toBe(403);
      expect((await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, member.cookie)).status).toBe(403);
    });

    it("quem tem TODAS as capacidades, sem ser admin, recebe 403 (nenhuma concede Settings)", async () => {
      const everything = await session(["member"]);
      await replaceCapabilities(handle.db, { userId: everything.id, actorId: everything.id, capabilities: CAPABILITIES.map((c) => c.name) });
      expect((await http().get("/api/admin/settings").set("Cookie", everything.cookie)).status).toBe(403);
      expect((await http().get("/api/admin/settings/options").set("Cookie", everything.cookie)).status).toBe(403);
      expect((await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, everything.cookie)).status).toBe(403);
    });
  });

  describe("semente da env (TASK-122, item 3)", () => {
    it("no primeiro boot a env vira linha; boot seguinte com outra env não sobrescreve", async () => {
      await boot({ DISCORD_STAFF_CHANNEL_ID: STAFF });
      expect(app.get(AppSettingsService).get("DISCORD_STAFF_CHANNEL_ID")).toBe(STAFF);
      await boot({ DISCORD_STAFF_CHANNEL_ID: PUBLIC_TEXT });
      expect(app.get(AppSettingsService).get("DISCORD_STAFF_CHANNEL_ID")).toBe(STAFF);
    });

    it("limpar no painel grava nulo, e a env não volta no boot seguinte", async () => {
      await boot({ DISCORD_BLACKLIST_CHANNEL_ID: TIMELINE });
      const admin = await session(["member", "admin"]);
      expect((await put("DISCORD_BLACKLIST_CHANNEL_ID", null, admin.cookie)).status).toBe(200);
      await boot({ DISCORD_BLACKLIST_CHANNEL_ID: TIMELINE });
      expect(app.get(AppSettingsService).get("DISCORD_BLACKLIST_CHANNEL_ID")).toBeNull();
    });

    it("id de 19 dígitos volta idêntico, sem perder precisão", async () => {
      const admin = await session(["member", "admin"]);
      expect((await put("DISCORD_TIMELINE_CHANNEL_ID", NINETEEN, admin.cookie)).status).toBe(200);
      const list = await http().get("/api/admin/settings").set("Cookie", admin.cookie);
      expect(list.body.settings.find((s: { key: string }) => s.key === "DISCORD_TIMELINE_CHANNEL_ID").value).toBe(NINETEEN);
    });

    it("a tela mostra o que falta: canal obrigatório sem valor fica em atenção, opcional em desligado", async () => {
      await boot();
      const admin = await session(["member", "admin"]);
      await put("DISCORD_TIMELINE_CHANNEL_ID", null, admin.cookie);
      await put("DISCORD_STAFF_CHANNEL_ID", null, admin.cookie);
      const rows = (await http().get("/api/admin/settings").set("Cookie", admin.cookie)).body.settings as { key: string; state: string }[];
      expect(rows.find((r) => r.key === "DISCORD_STAFF_CHANNEL_ID")?.state).toBe("attention");
      expect(rows.find((r) => r.key === "DISCORD_TIMELINE_CHANNEL_ID")?.state).toBe("off");
    });
  });

  describe("validação com o Discord (TASK-122, itens 6 e 7)", () => {
    it("cargo @everyone, cargo com Administrador e item de outro tipo são recusados com o motivo", async () => {
      const admin = await session(["member", "admin"]);
      const everyone = await put("DISCORD_MEMBER_ROLE_ID", EVERYONE_ROLE, admin.cookie);
      expect(everyone.status).toBe(400);
      expect(everyone.body.message).toContain("@everyone");
      expect((await put("DISCORD_MEMBER_ROLE_ID", ADMIN_ROLE, admin.cookie)).body.message).toContain("Administrador");
      const wrongType = await put("DISCORD_STAFF_CHANNEL_ID", VOICE, admin.cookie);
      expect(wrongType.status).toBe(400);
      expect(wrongType.body.message).toContain("canal de texto");
    });

    it("id que não existe na guild é recusado; formato errado também", async () => {
      const admin = await session(["member", "admin"]);
      expect((await put("DISCORD_STAFF_CHANNEL_ID", "999999999999999999", admin.cookie)).body.message).toContain("Não achei");
      expect((await put("DISCORD_STAFF_CHANNEL_ID", "staff", admin.cookie)).status).toBe(400);
    });

    it("canal visível para @everyone na staff ou na timeline grava e devolve aviso", async () => {
      const admin = await session(["member", "admin"]);
      const res = await put("DISCORD_STAFF_CHANNEL_ID", PUBLIC_TEXT, admin.cookie);
      expect(res.status).toBe(200);
      expect(res.body.warnings.join(" ")).toContain("visível para todos");
    });

    it("sem o Discord (bot desligado ou fora), grava e avisa que não conferiu", async () => {
      discordState.available = false;
      const admin = await session(["member", "admin"]);
      const res = await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, admin.cookie);
      expect(res.status).toBe(200);
      expect(res.body.warnings[0]).toContain("Não consegui conferir");
      const options = await http().get("/api/admin/settings/options").set("Cookie", admin.cookie);
      expect(options.body).toEqual({ available: false });
    });

    it("seletor devolve canais, cargos e categorias por nome quando o bot está ligado", async () => {
      const admin = await session(["member", "admin"]);
      const options = await http().get("/api/admin/settings/options").set("Cookie", admin.cookie);
      expect(options.body.available).toBe(true);
      expect(options.body.textChannels).toEqual([{ id: STAFF, name: "staff" }]);
      expect(options.body.roles).toEqual([{ id: ROLE, name: "Membro" }]);
    });

    it("chave desconhecida é 404", async () => {
      const admin = await session(["member", "admin"]);
      expect((await put("NAO_EXISTE", STAFF, admin.cookie)).status).toBe(404);
    });
  });

  describe("timeline (TASK-122, item 8)", () => {
    it("troca publica quem, o quê, de que valor para qual, depois do commit", async () => {
      const admin = await session(["member", "admin"]);
      await put("DISCORD_TIMELINE_CHANNEL_ID", null, admin.cookie);
      timeline.entries.length = 0;
      await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, admin.cookie);
      const entry = timeline.entries.at(-1);
      expect(entry).toMatchObject({ action: "settings.changed", actor: { kind: "user", userId: admin.id } });
      expect(entry?.details).toEqual([
        { name: "Configuração", value: "Canal da timeline" },
        { name: "De", value: "(vazio)" },
        { name: "Para", value: TIMELINE },
      ]);
    });

    it("gravar o mesmo valor não publica", async () => {
      const admin = await session(["member", "admin"]);
      await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, admin.cookie);
      const before = timeline.entries.length;
      await put("DISCORD_TIMELINE_CHANNEL_ID", TIMELINE, admin.cookie);
      expect(timeline.entries.length).toBe(before);
    });

    it("troca vale sem reiniciar: o serviço lê o valor novo na hora", async () => {
      const admin = await session(["member", "admin"]);
      await put("DISCORD_BLACKLIST_CHANNEL_ID", TIMELINE, admin.cookie);
      expect(app.get(AppSettingsService).get("DISCORD_BLACKLIST_CHANNEL_ID")).toBe(TIMELINE);
      await put("DISCORD_BLACKLIST_CHANNEL_ID", null, admin.cookie);
      expect(app.get(AppSettingsService).get("DISCORD_BLACKLIST_CHANNEL_ID")).toBeNull();
    });
  });

  describe("concorrência (TASK-122, testes)", () => {
    it("duas gravações da mesma chave ao mesmo tempo: uma fica, e a timeline encadeia o de/para", async () => {
      const admin = await session(["member", "admin"]);
      await put("DISCORD_BLACKLIST_CHANNEL_ID", null, admin.cookie);
      timeline.entries.length = 0;
      const [a, b] = await Promise.all([put("DISCORD_BLACKLIST_CHANNEL_ID", TIMELINE, admin.cookie), put("DISCORD_BLACKLIST_CHANNEL_ID", PUBLIC_TEXT, admin.cookie)]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      const final = app.get(AppSettingsService).get("DISCORD_BLACKLIST_CHANNEL_ID");
      expect([TIMELINE, PUBLIC_TEXT]).toContain(final);
      const [first, second] = timeline.entries;
      expect(first?.details?.[0]).toBeDefined();
      expect(second?.details?.find((d) => d.name === "Para")?.value).toBe(final);
      expect(second?.details?.find((d) => d.name === "De")?.value).toBe(first?.details?.find((d) => d.name === "Para")?.value);
    });
  });
});

