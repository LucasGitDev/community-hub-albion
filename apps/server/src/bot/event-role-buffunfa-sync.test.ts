import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, grantRole, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { EventDto } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EventAttendanceService } from "../economy/event-attendance.service.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

/**
 * Mudar o prêmio por role refaz o embed **uma vez**, com o valor novo junto do nome da role, e publica
 * **um** registro na timeline (TASK-090, AC#6, AC#7). Mesmo valor não edita nem publica. Falha de
 * timeline ou de Discord não desfaz a troca. Postgres real, Discord e timeline falsos.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: o prêmio por role não pode pular o teste de sync");

const MAIN = "710000000000000021";
const NOTICE = "Prêmio em Buffunfa: precisa de 90% de presença na call.";
const lastView = (calls: { mock: { calls: unknown[][] } }): EmbedView | undefined => calls.mock.calls.at(-1)?.at(-1) as EmbedView | undefined;
const eventoField = (view: EmbedView) => view.fields.find((f) => f.name === "Evento")!.value;

describe.skipIf(!baseUrl)("prêmio por role refaz o embed e publica na timeline (TASK-090, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let attendance: EventAttendanceService;
  let owner: string;
  let templateId: string;
  let close: () => Promise<void>;
  const timeline = new FakeTimelinePublisher();
  /** Publicador que pode quebrar sob demanda: o teste prova que a troca segue mesmo assim. */
  const flaky: TimelinePublisher & { broken: boolean } = {
    broken: false,
    publish(entry) {
      if (flaky.broken) throw new Error("timeline fora");
      timeline.publish(entry);
    },
  };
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
    const name = `${target.pathname.slice(1)}_server_role_buffunfa_sync`;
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
        EventAttendanceService,
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: flaky },
        { provide: EVENTS_CHANNEL_GATEWAY, useValue: gateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    attendance = moduleRef.get(EventAttendanceService);
    close = () => app.close();

    owner = (await member("741200000000000001")).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template do prêmio",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n },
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
    flaky.broken = false;
    gateway.postEvent.mockReset().mockResolvedValue("888000000000000021");
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.postCopy.mockReset().mockResolvedValue("999000000000000021");
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    gateway.deleteCopy.mockReset().mockResolvedValue(undefined);
  });

  async function member(discordId: string) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `p${discordId.slice(-4)}` });
    await grantRole(handle.db, user.id, "member");
    return user;
  }

  /** Evento aberto: a abertura já publica o embed pelo hook de transição. */
  async function openEvent(name: string): Promise<EventDto> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const result = await events.transition(created.event.id, "open", owner);
    if (!result.ok) throw new Error("não abriu");
    return (await events.get(created.event.id))!;
  }

  it("trocar o prêmio refaz o embed uma vez, com o valor novo junto do nome da role, e publica um registro com antes e depois", async () => {
    const event = await openEvent("Prêmio aberto");
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await attendance.setRoleValue((await events.get(event.id))!, null, 40n, owner);
    expect(result).toMatchObject({ ok: true, roles: 2 });

    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    const view = lastView(gateway.editEvent)!;
    expect(view.fields.map((f) => f.name)).toEqual(expect.arrayContaining(["Tank (0/2) · prêmio 40 BUF", "Healer (0/2) · prêmio 40 BUF"]));
    expect(eventoField(view)).toContain(NOTICE);
    const registro = timeline.only("event.role_buffunfa_changed");
    expect(registro).toMatchObject({ recordId: event.id, actor: { kind: "user", userId: owner } });
    expect(registro.list?.items).toEqual(["Tank: 0 BUF → 40 BUF", "Healer: 0 BUF → 40 BUF"]);
  });

  it("mesmo valor não edita o embed nem publica na timeline", async () => {
    const event = await openEvent("Prêmio igual");
    await attendance.setRoleValue((await events.get(event.id))!, null, 12n, owner);
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await attendance.setRoleValue((await events.get(event.id))!, null, 12n, owner);
    expect(result).toMatchObject({ ok: true, changes: [] });
    expect(timeline.entries).toEqual([]);
    expect(gateway.editEvent).not.toHaveBeenCalled();
  });

  it("falha da timeline não desfaz a troca nem deixa de refazer o embed", async () => {
    const event = await openEvent("Timeline fora");
    gateway.editEvent.mockClear();
    flaky.broken = true;

    const result = await attendance.setRoleValue((await events.get(event.id))!, null, 33n, owner);
    expect(result).toMatchObject({ ok: true, roles: 2 });
    expect((await events.get(event.id))!.roles.map((r) => r.buffunfaValue)).toEqual(["33", "33"]);
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
  });

  it("falha do Discord não desfaz a troca: a operação responde ok e o valor fica gravado", async () => {
    const event = await openEvent("Discord fora");
    gateway.editEvent.mockReset().mockRejectedValue(Object.assign(new Error("Discord 500"), { code: 500 }));

    const result = await attendance.setRoleValue((await events.get(event.id))!, null, 21n, owner);
    expect(result).toMatchObject({ ok: true, roles: 2 });
    expect((await events.get(event.id))!.roles.map((r) => r.buffunfaValue)).toEqual(["21", "21"]);
  });

  it("cancelado recusa com not_editable, sem timeline e sem editar o embed", async () => {
    const event = await openEvent("Prêmio cancelado");
    expect((await events.transition(event.id, "cancel", owner)).ok).toBe(true);
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await attendance.setRoleValue((await events.get(event.id))!, null, 50n, owner);
    expect(result).toEqual({ ok: false, reason: "not_editable", status: "cancelled" });
    expect(timeline.entries).toEqual([]);
    expect(gateway.editEvent).not.toHaveBeenCalled();
  });
});
