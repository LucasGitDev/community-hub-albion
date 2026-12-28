import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, grantRole, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER, type TimelineEntry, type TimelinePublisher } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

/**
 * Mudar as vagas de uma role refaz o embed **uma vez** e publica **um** registro na timeline (TASK-091,
 * AC#7, AC#8, T8), com Postgres real e Discord falso. Mesmo valor não sai nada, e falha de Discord ou de
 * timeline não desfaz a mudança.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: a mudança de vagas não pode pular o teste de sync");

const MAIN = "710000000000000011";
const discordError = (code: number) => Object.assign(new Error(`Discord ${code}`), { code });
const lastView = (calls: { mock: { calls: unknown[][] } }): EmbedView | undefined => calls.mock.calls.at(-1)?.at(-1) as EmbedView | undefined;

describe.skipIf(!baseUrl)("mudança de vagas refaz o embed e publica na timeline (TASK-091, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let signups: EventSignupsService;
  let owner: string;
  let templateId: string;
  let seq = 0;
  let close: () => Promise<void>;
  const timeline = new FakeTimelinePublisher();
  /** Publicador que pode quebrar sob demanda: o teste prova que a operação segue mesmo assim. */
  const flaky = { broken: false, publish: (entry: TimelineEntry) => (flaky.broken ? (() => { throw new Error("timeline fora"); })() : timeline.publish(entry)) } satisfies TimelinePublisher;
  const gateway = {
    mainChannelId: MAIN,
    postEvent: vi.fn<EventsChannelGateway["postEvent"]>(),
    editEvent: vi.fn<EventsChannelGateway["editEvent"]>(),
    postCopy: vi.fn<EventsChannelGateway["postCopy"]>(),
    editCopy: vi.fn<EventsChannelGateway["editCopy"]>(),
    deleteCopy: vi.fn<EventsChannelGateway["deleteCopy"]>(),
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_role_slots_sync`;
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
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: flaky },
        { provide: EVENTS_CHANNEL_GATEWAY, useValue: gateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    signups = moduleRef.get(EventSignupsService);
    close = () => app.close();

    owner = (await member("741100000000000001")).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template do sync das vagas",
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
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    flaky.broken = false;
    gateway.postEvent.mockReset().mockResolvedValue("888000000000000001");
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.postCopy.mockReset().mockResolvedValue("999000000000000001");
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    gateway.deleteCopy.mockReset().mockResolvedValue(undefined);
  });

  async function member(discordId: string) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `s${discordId.slice(-4)}` });
    await grantRole(handle.db, user.id, "member");
    return user;
  }

  /** Evento aberto com Tank 1 vaga: a abertura já publica o embed pelo hook de transição. */
  async function openEvent(name: string): Promise<EventDto> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const result = await events.transition(created.event.id, "open", owner);
    if (!result.ok) throw new Error("não abriu");
    return (await events.get(created.event.id))!;
  }

  const tankOf = async (eventId: string) => (await events.get(eventId))!.roles.find((r) => r.name === "Tank")!.id;

  /** Entra na Tank com a inscrição real: confirmado enquanto há vaga, espera depois. */
  async function join(eventId: string, slotId: string) {
    const discordId = `74110000000000${String(++seq).padStart(4, "0")}`;
    const user = await member(discordId);
    const result = await signups.join(eventId, user.id, slotId);
    if (!result.ok) throw new Error(result.reason);
    return { userId: user.id, discordId };
  }

  it("aumentar promovendo da espera refaz o embed uma vez, com as vagas novas e quem subiu, e registra um só na timeline", async () => {
    const event = await openEvent("Aumentar promovendo");
    const tank = await tankOf(event.id);
    await join(event.id, tank);
    const b = await join(event.id, tank);
    const c = await join(event.id, tank);
    await join(event.id, tank);
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await events.setRoleSlots(event.id, tank, 3, owner);
    expect(result).toMatchObject({ ok: true, changed: true, before: 1, after: 3 });
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(lastView(gateway.editEvent))).toContain(`<@${b.discordId}>`);
    expect(JSON.stringify(lastView(gateway.editEvent))).toContain(`<@${c.discordId}>`);

    expect(timeline.ofAction("event.role_slots_changed")).toHaveLength(1);
    expect(timeline.only("event.role_slots_changed")).toMatchObject({
      recordId: event.id,
      target: { id: event.id },
      actor: { kind: "user", userId: owner },
      details: [
        { name: "Role", value: "Tank" },
        { name: "Antes", value: "1" },
        { name: "Depois", value: "3" },
        { name: "Promovidos da espera", value: "2" },
      ],
      list: { title: "Promovidos da espera" },
    });
    expect(timeline.only("event.role_slots_changed").list?.items).toHaveLength(2);
    expect(timeline.actions()).toEqual(["event.role_slots_changed"]);
  });

  it("mesmo valor não publica na timeline nem edita o embed", async () => {
    const event = await openEvent("Mesmo valor");
    const tank = await tankOf(event.id);
    gateway.editEvent.mockClear();
    timeline.clear();
    const result = await events.setRoleSlots(event.id, tank, 1, owner);
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(timeline.entries).toEqual([]);
    expect(gateway.editEvent).not.toHaveBeenCalled();
  });

  it("reduzir recusado não publica nada", async () => {
    const event = await openEvent("Recusado");
    const tank = await tankOf(event.id);
    expect((await events.setRoleSlots(event.id, tank, 2, owner)).ok).toBe(true);
    await join(event.id, tank);
    await join(event.id, tank);
    gateway.editEvent.mockClear();
    timeline.clear();
    const result = await events.setRoleSlots(event.id, tank, 1, owner);
    expect(result).toMatchObject({ ok: false, reason: "below_confirmed", confirmed: 2, slots: 1 });
    expect(timeline.entries).toEqual([]);
    expect(gateway.editEvent).not.toHaveBeenCalled();
  });

  it("em andamento: ninguém sobe, a timeline diz ninguém e o embed é atualizado uma vez", async () => {
    const event = await openEvent("Em andamento");
    const tank = await tankOf(event.id);
    await join(event.id, tank);
    await join(event.id, tank);
    expect((await events.transition(event.id, "start", owner)).ok).toBe(true);
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await events.setRoleSlots(event.id, tank, 2, owner);
    expect(result).toMatchObject({ ok: true, changed: true, promoted: [] });
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    expect(timeline.only("event.role_slots_changed").details).toContainEqual({ name: "Promovidos da espera", value: "ninguém" });
    expect(timeline.only("event.role_slots_changed").list).toBeUndefined();
  });

  it("falha do Discord e da timeline não desfaz a mudança", async () => {
    const event = await openEvent("Discord e timeline caem");
    const tank = await tankOf(event.id);
    gateway.editEvent.mockRejectedValue(discordError(50013));
    flaky.broken = true;

    const result = await events.setRoleSlots(event.id, tank, 2, owner);
    expect(result).toMatchObject({ ok: true, changed: true, after: 2 });
    expect((await events.get(event.id))!.roles.find((r) => r.id === tank)!.slots).toBe(2);

    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    flaky.broken = false;
  });
});
