import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, runMigrations, saveEventTemplate, listEventRoles, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto, Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventSignupsCloseService } from "./events-signups-close.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP do horário não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";
const MISSING = "00000000-0000-4000-8000-000000000000";
const timeline = new FakeTimelinePublisher();

/** Horários de longe no futuro: o agendador de verdade (relógio real) não fecha estes eventos sozinho. */
const START = "2099-06-01T22:00:00.000Z";
const CLOSE = "2099-06-01T21:00:00.000Z";
/** Horário que já passou (o agendador real fecha na próxima passada). */
const PAST = "2020-01-01T20:00:00.000Z";

/** Frase esperada por estado (o arquivado vem do guard de edição, não da regra de horário). */
const FROZEN_TEXT: Record<string, string> = {
  running: "O evento está em andamento: o horário só muda até o evento começar.",
  finished: "O evento está finalizado: o horário só muda até o evento começar.",
  cancelled: "O evento está cancelado: o horário só muda até o evento começar.",
  archived: "Evento arquivado não pode mais ser editado.",
};

/**
 * `PATCH /api/events/:id/schedule` e `POST /api/events/:id/reopen` (TASK-094, AC#1 a AC#5, AC#8). Mesma
 * permissão de "Mudar vagas": `update` em `Event` com a condição de dono. Recusas são 409 com a frase do
 * serviço, 400 para corpo inválido, 404 para evento inexistente. Evento alheio leva 403 sem dado nenhum.
 */
describe.skipIf(!baseUrl)("horário do evento e reabertura HTTP (TASK-094, Postgres real)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let staff: string;
  let admin: string;
  let caller: string;
  let otherCaller: string;
  let member: string;
  let callerId: string;
  let templateId: string;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_schedule_http`;
    target.pathname = `/${name}`;
    const adminDb = createDb(baseUrl!, { max: 1 });
    await adminDb.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await adminDb.db.execute(sql.raw(`create database "${name}"`));
    await adminDb.close();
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
    [staff, admin, caller, otherCaller, member] = await Promise.all([
      login("751000000000000001", ["member", "staff"]),
      login("751000000000000005", ["member", "admin"]),
      login("751000000000000002", ["member", "caller"]),
      login("751000000000000003", ["member", "caller"]),
      login("751000000000000004", ["member"]),
    ]);
    callerId = (await upsertUserByDiscordId(handle.db, { discordId: "751000000000000002", discordUsername: "u002" })).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template HTTP do horário",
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

  beforeEach(() => {
    timeline.clear();
  });

  async function login(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return `ah_session=${token}`;
  }

  const http = () => request(app.getHttpServer());
  const send = (method: "post" | "patch", path: string, cookie: string | null, body: object = {}) => {
    const req = http()[method](path).set("Origin", PUBLIC_URL);
    if (cookie) req.set("Cookie", cookie);
    return req.send(body);
  };
  const patchSchedule = (eventId: string, cookie: string | null, body: object) => send("patch", `/api/events/${eventId}/schedule`, cookie, body);
  const reopen = (eventId: string, cookie: string | null, body: object = {}) => send("post", `/api/events/${eventId}/reopen`, cookie, body);
  const transition = (eventId: string, action: string, cookie: string, body: object = {}) => send("post", `/api/events/${eventId}/transitions/${action}`, cookie, body);

  /** Evento novo do caller, em rascunho, com os horários pedidos. */
  async function draft(times: { startsAt?: string | null; signupsCloseAt?: string | null } = { startsAt: START, signupsCloseAt: CLOSE }): Promise<EventDto> {
    const created = await send("post", "/api/events", caller, { templateId, name: `Horário ${++seq}`, ...times });
    expect(created.status).toBe(201);
    return created.body as EventDto;
  }

  /** Levado ao estado pedido pelas ações reais da API (não por escrita direta). */
  async function eventIn(state: "draft" | "open" | "closed" | "running" | "finished" | "cancelled" | "archived", times?: { startsAt?: string | null; signupsCloseAt?: string | null }): Promise<EventDto> {
    const event = await draft(times);
    const steps: Record<typeof state, string[]> = {
      draft: [],
      open: ["open"],
      closed: ["open", "close"],
      running: ["open", "start"],
      finished: ["open", "start", "finish"],
      cancelled: ["cancel"],
      archived: ["open", "start", "finish", "archive"],
    };
    for (const step of steps[state]) expect((await transition(event.id, step, caller, step === "cancel" ? { reason: "teste" } : {})).status).toBe(200);
    return event;
  }

  describe("editar início e fechamento", () => {
    it("o dono muda só o início, só o fechamento e os dois juntos, em rascunho", async () => {
      const event = await draft();
      const onlyStart = await patchSchedule(event.id, caller, { startsAt: "2099-06-01T23:00:00.000Z" });
      expect(onlyStart.status).toBe(200);
      expect((onlyStart.body as EventDto).startsAt).toBe("2099-06-01T23:00:00.000Z");
      expect((onlyStart.body as EventDto).signupsCloseAt).toBe(CLOSE);
      const onlyClose = await patchSchedule(event.id, caller, { signupsCloseAt: "2099-06-01T20:00:00.000Z" });
      expect((onlyClose.body as EventDto).signupsCloseAt).toBe("2099-06-01T20:00:00.000Z");
      const both = await patchSchedule(event.id, caller, { startsAt: START, signupsCloseAt: CLOSE });
      expect(both.status).toBe(200);
      expect(both.body as EventDto).toMatchObject({ startsAt: START, signupsCloseAt: CLOSE, status: "draft" });
    });

    it("muda em aberto e em fechado, sem reabrir sozinho", async () => {
      const open = await eventIn("open");
      expect((await patchSchedule(open.id, caller, { signupsCloseAt: "2099-06-01T20:30:00.000Z" })).status).toBe(200);
      const closed = await eventIn("closed");
      const moved = await patchSchedule(closed.id, caller, { startsAt: "2099-06-02T22:00:00.000Z" });
      expect(moved.status).toBe(200);
      expect((moved.body as EventDto).status).toBe("closed");
    });

    it("limpa um horário com null", async () => {
      const event = await draft();
      const cleared = await patchSchedule(event.id, caller, { signupsCloseAt: null });
      expect(cleared.status).toBe(200);
      expect((cleared.body as EventDto).signupsCloseAt).toBeNull();
      expect((cleared.body as EventDto).startsAt).toBe(START);
    });

    it("staff e admin mudam o horário de um evento que não é deles", async () => {
      const event = await draft();
      expect((await patchSchedule(event.id, staff, { startsAt: "2099-06-03T22:00:00.000Z" })).status).toBe(200);
      expect((await patchSchedule(event.id, admin, { startsAt: "2099-06-04T22:00:00.000Z" })).status).toBe(200);
    });

    it("caller de outro evento e membro comum levam 403 sem nenhum dado do evento", async () => {
      const event = await draft();
      for (const cookie of [otherCaller, member]) {
        const res = await patchSchedule(event.id, cookie, { startsAt: "2099-06-05T22:00:00.000Z" });
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain(event.name);
        expect(JSON.stringify(res.body)).not.toContain(START);
      }
      expect(await patchSchedule(event.id, null, { startsAt: START })).toMatchObject({ status: 401 });
    });

    it("corpo vazio, data inválida e fechamento depois do início são 400", async () => {
      const event = await draft();
      expect((await patchSchedule(event.id, caller, {})).status).toBe(400);
      expect((await patchSchedule(event.id, caller, { startsAt: "amanhã" })).status).toBe(400);
      const late = await patchSchedule(event.id, caller, { startsAt: "2099-06-01T20:00:00.000Z", signupsCloseAt: "2099-06-01T21:00:00.000Z" });
      expect(late.status).toBe(400);
      expect(late.body.message).toBe("As inscrições precisam fechar até o início do evento.");
      // Ordem com o horário que já está gravado: fechamento antigo 21:00, início novo 20:00.
      const withStored = await patchSchedule(event.id, caller, { startsAt: "2099-06-01T20:00:00.000Z" });
      expect(withStored.status).toBe(400);
      expect(withStored.body.message).toBe("As inscrições precisam fechar até o início do evento.");
    });

    it("em andamento, finalizado, cancelado e arquivado recusam com 409 dizendo o estado", async () => {
      for (const state of ["running", "finished", "cancelled", "archived"] as const) {
        const event = await eventIn(state);
        const res = await patchSchedule(event.id, caller, { startsAt: "2099-06-09T22:00:00.000Z" });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(FROZEN_TEXT[state]);
      }
    });

    it("publica um registro por horário que mudou, com antes e depois em Brasília (ME8)", async () => {
      const event = await draft();
      await patchSchedule(event.id, caller, { startsAt: "2099-06-01T23:00:00.000Z" });
      expect(timeline.only("event.starts_at_changed")).toMatchObject({
        recordId: event.id,
        actor: { kind: "user", userId: callerId },
        details: [
          { name: "Antes", value: "01/06/2099 19:00" },
          { name: "Depois", value: "01/06/2099 20:00" },
        ],
      });
      expect(timeline.ofAction("event.signups_close_changed")).toEqual([]);
    });

    it("mudança que não muda nada não publica na timeline", async () => {
      const event = await draft();
      timeline.clear();
      const res = await patchSchedule(event.id, caller, { startsAt: START, signupsCloseAt: CLOSE });
      expect(res.status).toBe(200);
      expect(timeline.entries).toEqual([]);
    });
  });

  describe("reabrir inscrições fechadas", () => {
    it("só reabre de fechado: aberto recusa com 409 dizendo o estado", async () => {
      const event = await eventIn("open");
      const res = await reopen(event.id, caller);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe("O evento está com inscrições abertas: só dá para reabrir inscrições fechadas.");
    });

    it("reabre fechado com fechamento futuro, sem tocar em confirmados, e publica a ação própria da timeline", async () => {
      const event = await eventIn("closed");
      const res = await reopen(event.id, caller);
      expect(res.status).toBe(200);
      expect(res.body as EventDto).toMatchObject({ status: "open", signupsCloseAt: CLOSE, closedAt: null });
      expect(timeline.only("event.signups_reopened")).toMatchObject({
        recordId: event.id,
        actor: { kind: "user", userId: callerId },
        details: [
          { name: "Estado", value: "fechado → aberto" },
          { name: "Promovidos da espera", value: "ninguém" },
        ],
      });
    });

    it("fechamento já passado recusa com 409 quando nenhum horário novo vem; com horário novo ou null, reabre na mesma chamada", async () => {
      const event = await eventIn("closed", { startsAt: START, signupsCloseAt: PAST });
      const refused = await reopen(event.id, caller);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toBe("O fechamento das inscrições já passou: informe um fechamento futuro ou deixe sem horário de fechamento.");
      expect((await send("post", `/api/events/${event.id}/reopen`, caller, {})).status).toBe(409);

      const clearedClose = await reopen(event.id, caller, { signupsCloseAt: null });
      expect(clearedClose.status).toBe(200);
      expect(clearedClose.body as EventDto).toMatchObject({ status: "open", signupsCloseAt: null });
      expect(timeline.only("event.signups_reopened").details).toContainEqual({ name: "Fechamento das inscrições", value: "01/01/2020 17:00 → sem horário" });
    });

    it("com fechamento novo futuro numa chamada só, reabre mesmo que o antigo tenha passado", async () => {
      const event = await eventIn("closed", { startsAt: START, signupsCloseAt: PAST });
      const res = await reopen(event.id, caller, { signupsCloseAt: CLOSE });
      expect(res.status).toBe(200);
      expect(res.body as EventDto).toMatchObject({ status: "open", signupsCloseAt: CLOSE });
    });

    it("início já passado recusa com 409 e a ordem entre horários é 400", async () => {
      const event = await eventIn("closed", { startsAt: PAST, signupsCloseAt: null });
      const started = await reopen(event.id, caller);
      expect(started.status).toBe(409);
      expect(started.body.message).toBe("O horário de início já passou: só dá para reabrir inscrições antes do início. Ajuste o horário de início ou deixe sem horário.");
      const order = await reopen(event.id, caller, { startsAt: "2099-06-01T20:00:00.000Z", signupsCloseAt: "2099-06-01T21:00:00.000Z" });
      expect(order.status).toBe(400);
    });

    it("outro caller e membro comum levam 403 ao reabrir", async () => {
      const event = await eventIn("closed");
      expect((await reopen(event.id, otherCaller)).status).toBe(403);
      expect((await reopen(event.id, member)).status).toBe(403);
    });

    it("evento inexistente é 404 e id inválido é 400", async () => {
      expect((await reopen(MISSING, caller)).status).toBe(404);
      expect((await reopen("nao-e-uuid", caller)).status).toBe(400);
    });

    it("o fechamento automático obedece ao horário novo: não fecha antes dele, fecha depois", async () => {
      const event = await eventIn("closed");
      expect((await reopen(event.id, caller, { signupsCloseAt: "2099-06-01T20:00:00.000Z" })).status).toBe(200);
      // O agendador real lê o horário gravado: com o fechamento no futuro, a passada não mexe no evento.
      const scheduler = app.get(EventSignupsCloseService);
      expect(await scheduler.sweep()).toBe(0);
      const still = await http().get(`/api/events/${event.id}`).set("Cookie", caller);
      expect((still.body as EventDto).status).toBe("open");
      // Antecipa o fechamento para um horário já passado: a próxima passada fecha, como na criação.
      expect((await patchSchedule(event.id, caller, { signupsCloseAt: PAST })).status).toBe(200);
      expect(await scheduler.sweep()).toBeGreaterThanOrEqual(1);
      const closed = await http().get(`/api/events/${event.id}`).set("Cookie", caller);
      expect((closed.body as EventDto).status).toBe("closed");
      // O fechamento da preparação (manual) também está na timeline: quero o que veio do agendador.
      const autoClosed = timeline.ofAction("event.signups_closed").filter((e) => e.recordId === event.id && e.actor.kind === "system");
      expect(autoClosed).toHaveLength(1);
      expect(autoClosed[0]?.actor).toEqual({ kind: "system", name: "Fechamento automático" });
    });
  });
});
