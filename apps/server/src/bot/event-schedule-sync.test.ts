import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, grantRole, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto, Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { AccountService } from "../members/account.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: o horário do evento não pode pular os testes de embed");

const MAIN = "770000000000000001";
const ALLIES = "770000000000000002";
const START = "2099-06-01T22:00:00.000Z";
const CLOSE = "2099-06-01T21:00:00.000Z";
const NEW_START = "2099-06-01T23:00:00.000Z";

/** Segundos Unix, como o embed escreve o horário (`<t:…:f>`). */
const stamp = (iso: string) => `<t:${Math.floor(Date.parse(iso) / 1000)}:f>`;

const discordError = (code: number) => Object.assign(new Error(`Discord ${code}`), { code });
const lastView = (calls: { mock: { calls: unknown[][] } }): EmbedView | undefined => calls.mock.calls.at(-1)?.at(-1) as EmbedView | undefined;
const viewText = (view: EmbedView | undefined) => JSON.stringify(view ?? {});

/**
 * Horário e reabertura refazem o embed (TASK-094, AC#6, ME8): o embed mostra o início novo, os botões voltam
 * a ficar ativos ao reabrir, falha do Discord não desfaz a mudança, a timeline sai uma vez, e as cópias
 * (TASK-062) também recebem o horário novo. Postgres real e Discord falso.
 */
describe.skipIf(!baseUrl)("horário e reabertura refazem o embed e a timeline (TASK-094, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let embeds: EventEmbedService;
  let close: () => Promise<void>;
  let templateId: string;
  let owner: string;
  let posted = 0;
  const timeline = new FakeTimelinePublisher();
  const gateway = {
    mainChannelId: () => MAIN,
    postEvent: vi.fn<EventsChannelGateway["postEvent"]>(),
    editEvent: vi.fn<EventsChannelGateway["editEvent"]>(),
    postCopy: vi.fn<EventsChannelGateway["postCopy"]>(),
    editCopy: vi.fn<EventsChannelGateway["editCopy"]>(),
    deleteCopy: vi.fn<EventsChannelGateway["deleteCopy"]>(),
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_schedule_sync`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventsService,
        EventSignupsService,
        EventEmbedService,
        AccountService,
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: EVENTS_CHANNEL_GATEWAY, useValue: gateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    embeds = moduleRef.get(EventEmbedService);
    close = () => app.close();

    owner = await member("780000000000000001", ["member", "caller"]);
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template do horário",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    gateway.postEvent.mockReset().mockImplementation(async () => `88800000000000${String(++posted).padStart(4, "0")}`);
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.postCopy.mockReset().mockImplementation(async () => `99900000000000${String(++posted).padStart(4, "0")}`);
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    gateway.deleteCopy.mockReset().mockResolvedValue(undefined);
  });

  async function member(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `s${discordId.slice(-4)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    return user.id;
  }

  /** Evento com início e fechamento, aberto (a abertura publica a mensagem original pelo hook). */
  async function openEvent(name: string): Promise<EventDto> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: new Date(START), signupsCloseAt: new Date(CLOSE), ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const result = await events.transition(created.event.id, "open", owner);
    if (!result.ok) throw new Error("não abriu");
    return (await events.get(created.event.id))!;
  }

  it("mudar o início atualiza a mensagem original com o horário novo e publica antes e depois", async () => {
    const event = await openEvent("Início novo");
    gateway.editEvent.mockClear();
    const result = await events.changeSchedule(event.id, { startsAt: new Date(NEW_START) }, owner);
    expect(result.ok).toBe(true);
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    expect(viewText(lastView(gateway.editEvent))).toContain(stamp(NEW_START));
    expect(viewText(lastView(gateway.editEvent))).not.toContain(stamp(START));
    expect(timeline.only("event.starts_at_changed")).toMatchObject({ recordId: event.id, details: [{ name: "Antes", value: "01/06/2099 19:00" }, { name: "Depois", value: "01/06/2099 20:00" }] });
  });

  it("mudança que não muda nada não edita a mensagem nem publica", async () => {
    const event = await openEvent("Sem mudança");
    gateway.editEvent.mockClear();
    timeline.clear();
    await events.changeSchedule(event.id, { startsAt: new Date(START), signupsCloseAt: new Date(CLOSE) }, owner);
    expect(gateway.editEvent).not.toHaveBeenCalled();
    expect(timeline.entries).toEqual([]);
  });

  it("fechar as inscrições desativa os botões, e reabrir os reativa, com o horário novo no embed", async () => {
    const event = await openEvent("Reabre");
    expect(await events.transition(event.id, "close", owner)).toMatchObject({ ok: true });
    expect(lastView(gateway.editEvent)?.buttons.every((b) => b.disabled === true)).toBe(true);

    const reopened = await events.reopen(event.id, { signupsCloseAt: new Date("2099-06-01T20:30:00.000Z") }, owner);
    expect(reopened.ok).toBe(true);
    const view = lastView(gateway.editEvent);
    expect(view?.buttons.length).toBeGreaterThan(0);
    expect(view?.buttons.some((b) => b.disabled)).toBe(false);
    expect(view?.buttons.every((b) => !b.disabled)).toBe(true);
    expect(timeline.only("event.signups_reopened")).toMatchObject({ recordId: event.id });
  });

  it("reabrir não publica 'Inscrições abertas' de novo: a ação própria da reabertura é a única", async () => {
    const event = await openEvent("Sem abertura duplicada");
    await events.transition(event.id, "close", owner);
    timeline.clear();
    await events.reopen(event.id, {}, owner);
    expect(timeline.actions()).toEqual(["event.signups_reopened"]);
  });

  it("falha do Discord ao editar a mensagem não desfaz o horário nem a reabertura, e a timeline sai mesmo assim", async () => {
    const event = await openEvent("Discord cai");
    await events.transition(event.id, "close", owner);
    gateway.editEvent.mockRejectedValueOnce(discordError(50013));
    timeline.clear();
    const result = await events.changeSchedule(event.id, { startsAt: new Date(NEW_START) }, owner);
    expect(result.ok).toBe(true);
    expect((await events.get(event.id))!.startsAt).toBe(new Date(NEW_START).toISOString());

    gateway.editEvent.mockRejectedValueOnce(discordError(50013));
    const reopened = await events.reopen(event.id, {}, owner);
    expect(reopened.ok).toBe(true);
    expect((await events.get(event.id))!.status).toBe("open");
    expect(timeline.actions()).toEqual(["event.starts_at_changed", "event.signups_reopened"]);
  });

  it("as cópias por canal (TASK-062) recebem o horário novo e a reabertura", async () => {
    const event = await openEvent("Cópias");
    expect(await embeds.republish(event.id, { id: ALLIES, name: "aliados" }, owner)).toMatchObject({ ok: true, outcome: "posted" });
    gateway.editCopy.mockClear();

    await events.changeSchedule(event.id, { startsAt: new Date(NEW_START) }, owner);
    const copyCalls = gateway.editCopy.mock.calls.filter(([channel]) => channel === ALLIES);
    expect(copyCalls.length).toBeGreaterThan(0);
    expect(viewText(copyCalls.at(-1)?.[2])).toContain(stamp(NEW_START));

    await events.transition(event.id, "close", owner);
    gateway.editCopy.mockClear();
    await events.reopen(event.id, {}, owner);
    const reopenedCopy = gateway.editCopy.mock.calls.filter(([channel]) => channel === ALLIES).at(-1)?.[2];
    expect((reopenedCopy as EmbedView).buttons.some((b) => b.disabled)).toBe(false);
  });
});
