import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, grantRole, listEventRoles, listEventSignups, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { eventJoinButtonId, type EventDto } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

/**
 * Adicionar, renomear e tirar role do evento já criado (TASK-092, ME6, ME8) refaz o embed **uma vez** e
 * publica **um** registro na timeline com ator, evento, antes e depois. Com Postgres real e Discord falso.
 * O que este arquivo prova: o botão da role tirada some do embed, recusas não publicam nada, falha de
 * timeline não desfaz a mudança, e template e outros eventos continuam como estavam.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: as roles do evento não podem pular o teste de sync");

const MAIN = "710000000000000022";
const lastView = (calls: { mock: { calls: unknown[][] } }): EmbedView | undefined => calls.mock.calls.at(-1)?.at(-1) as EmbedView | undefined;

describe.skipIf(!baseUrl)("roles do evento refazem o embed e publicam na timeline (TASK-092, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let signups: EventSignupsService;
  let owner: string;
  let templateId: string;
  let seq = 0;
  let close: () => Promise<void>;
  const timeline = new FakeTimelinePublisher();
  /** Publicador que pode quebrar sob demanda: a operação precisa seguir mesmo assim. */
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
    const name = `${target.pathname.slice(1)}_server_roles_edit_sync`;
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

    owner = (await member("742100000000000001")).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template das roles editadas",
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
    gateway.postEvent.mockReset().mockResolvedValue("888000000000000022");
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.postCopy.mockReset().mockResolvedValue("999000000000000022");
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    gateway.deleteCopy.mockReset().mockResolvedValue(undefined);
  });

  async function member(discordId: string) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `r${discordId.slice(-4)}` });
    await grantRole(handle.db, user.id, "member");
    return user;
  }

  /** Evento aberto com Tank e Healer, 1 vaga cada, publicado pela transição (o embed sai dali). */
  async function openEvent(name: string): Promise<EventDto> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const result = await events.transition(created.event.id, "open", owner);
    if (!result.ok) throw new Error("não abriu");
    return (await events.get(created.event.id))!;
  }

  const slotOf = (event: EventDto, name: string) => event.roles.find((r) => r.name === name)!.id;

  async function join(eventId: string, slotId: string) {
    const discordId = `74220000000000${String(++seq).padStart(4, "0")}`;
    const user = await member(discordId);
    const result = await signups.join(eventId, user.id, slotId);
    if (!result.ok) throw new Error(result.reason);
    return user.id;
  }

  it("adicionar com nome livre refaz o embed uma vez e publica um registro com antes e depois", async () => {
    const event = await openEvent("Adicionar livre");
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await events.addRole(event.id, { name: "Guilda", slots: 2, buffunfaValue: 40n }, owner);
    expect(result).toMatchObject({ ok: true, name: "Guilda", slots: 2, buffunfaValue: 40n });
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(lastView(gateway.editEvent))).toContain("Guilda");
    expect(timeline.actions()).toEqual(["event.role_added"]);
    expect(timeline.only("event.role_added")).toMatchObject({
      recordId: event.id,
      target: { id: event.id },
      actor: { kind: "user", userId: owner },
      details: [
        { name: "Antes", value: "não existia" },
        { name: "Depois", value: "Guilda · 2 vagas · prêmio 40 BUF" },
      ],
    });
  });

  it("renomear com inscrito: o embed e a timeline mostram o nome novo, e o inscrito fica na role", async () => {
    const event = await openEvent("Renomear com inscrito");
    const healer = slotOf(event, "Healer");
    const who = await join(event.id, healer);
    gateway.editEvent.mockClear();
    timeline.clear();

    const result = await events.renameRole(event.id, healer, "Cura", owner);
    expect(result).toMatchObject({ ok: true, changed: true, before: "Healer", after: "Cura", signupsRenamed: 1 });
    expect(gateway.editEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(lastView(gateway.editEvent))).toContain("Cura");
    expect(timeline.only("event.role_renamed")).toMatchObject({
      recordId: event.id,
      details: [
        { name: "Antes", value: "Healer" },
        { name: "Depois", value: "Cura" },
        { name: "Inscrições com o nome novo", value: "1" },
      ],
    });
    const active = (await listEventSignups(handle.db, event.id)).find((s) => s.userId === who);
    expect(active).toMatchObject({ slotId: healer, roleName: "Cura", status: "confirmed" });
  });

  it("renomear para o mesmo nome não publica nada", async () => {
    const event = await openEvent("Renomear igual");
    gateway.editEvent.mockClear();
    timeline.clear();
    const result = await events.renameRole(event.id, slotOf(event, "Tank"), "Tank", owner);
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(gateway.editEvent).not.toHaveBeenCalled();
    expect(timeline.actions()).toEqual([]);
  });

  it("tirar role vazia: o botão dela some do embed e a timeline registra a saída", async () => {
    const event = await openEvent("Tirar vazia");
    const healer = slotOf(event, "Healer");
    gateway.editEvent.mockClear();
    timeline.clear();

    expect(await events.removeRole(event.id, healer, owner)).toEqual({ ok: true, roleName: "Healer", slotId: healer });
    const view = lastView(gateway.editEvent)!;
    expect(view.buttons.map((b) => b.customId)).not.toContain(eventJoinButtonId(healer));
    expect(timeline.only("event.role_removed")).toMatchObject({ recordId: event.id, details: [{ name: "Antes", value: "Healer" }, { name: "Depois", value: "tirada do evento" }] });
  });

  it("tirar com inscrito é recusado sem publicar nem refazer o embed", async () => {
    const event = await openEvent("Tirar com inscrito");
    const tank = slotOf(event, "Tank");
    await join(event.id, tank);
    gateway.editEvent.mockClear();
    timeline.clear();

    expect(await events.removeRole(event.id, tank, owner)).toEqual({ ok: false, reason: "has_signups", roleName: "Tank", active: 1 });
    expect(gateway.editEvent).not.toHaveBeenCalled();
    expect(timeline.actions()).toEqual([]);
  });

  it("nome repetido recusado não publica nem refaz o embed", async () => {
    const event = await openEvent("Nome repetido");
    gateway.editEvent.mockClear();
    timeline.clear();
    expect(await events.addRole(event.id, { name: "tank", slots: 1, buffunfaValue: 0n }, owner)).toEqual({ ok: false, reason: "name_taken", name: "tank" });
    expect(gateway.editEvent).not.toHaveBeenCalled();
    expect(timeline.actions()).toEqual([]);
  });

  it("falha da timeline não desfaz a adição nem a remoção", async () => {
    const event = await openEvent("Timeline quebrada");
    flaky.broken = true;
    const added = await events.addRole(event.id, { name: "Escudo", slots: 1, buffunfaValue: 0n }, owner);
    expect(added.ok).toBe(true);
    const removed = await events.removeRole(event.id, slotOf(event, "Healer"), owner);
    expect(removed.ok).toBe(true);
    expect((await events.get(event.id))!.roles.map((r) => r.name)).toEqual(["Tank", "Escudo"]);
  });

  it("template e outros eventos não mudam quando um evento ganha, perde ou renomeia role", async () => {
    const event = await openEvent("Isolado");
    const other = await openEvent("Vizinho");
    const before = (await events.get(other.id))!.roles.map((r) => r.name);
    await events.addRole(event.id, { name: "Só aqui", slots: 1, buffunfaValue: 0n }, owner);
    await events.renameRole(event.id, slotOf(event, "Tank"), "Escudeiro", owner);
    await events.removeRole(event.id, slotOf(event, "Healer"), owner);
    expect((await events.get(other.id))!.roles.map((r) => r.name)).toEqual(before);
    const fresh = await openEvent("Template depois");
    expect(fresh.roles.map((r) => r.name)).toEqual(["Tank", "Healer"]);
  });

  it("botão de role tirada responde pelo serviço: role inexistente vira unknown_role, sem inscrever", async () => {
    const event = await openEvent("Botão antigo");
    const healer = slotOf(event, "Healer");
    await events.removeRole(event.id, healer, owner);
    expect(await signups.join(event.id, owner, healer)).toEqual({ ok: false, reason: "unknown_role" });
  });
});
