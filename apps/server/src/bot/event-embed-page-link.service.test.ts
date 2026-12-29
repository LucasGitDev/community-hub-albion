import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, grantRole, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

/**
 * O que o `EventEmbedService` publica de fato no canal de eventos (TASK-110, AC#2): com `PUBLIC_URL` em https a
 * mensagem leva o link da página no título e como último botão; sem ela, ou com http, a mensagem sai como antes.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste do link do embed não pode ser pulado");

const PAGE_ORIGIN = "https://painel.exemplo.com";

describe.skipIf(!baseUrl)("embed de evento publica o link da página (TASK-110, Postgres real + canal falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let signups: EventSignupsService;
  let templateId: string;
  let owner: string;
  let close: () => Promise<void>;
  const timeline = new FakeTimelinePublisher();
  let posted = 0;
  const gateway = {
    mainChannelId: "523456789012345678",
    postEvent: vi.fn<EventsChannelGateway["postEvent"]>(),
    editEvent: vi.fn<EventsChannelGateway["editEvent"]>(),
    postCopy: vi.fn<EventsChannelGateway["postCopy"]>(),
    editCopy: vi.fn<EventsChannelGateway["editCopy"]>(),
    deleteCopy: vi.fn<EventsChannelGateway["deleteCopy"]>(),
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_page_link`;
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
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: EVENTS_CHANNEL_GATEWAY, useValue: gateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    signups = moduleRef.get(EventSignupsService);
    close = () => app.close();

    const user = await upsertUserByDiscordId(handle.db, { discordId: "750000000000000099", discordUsername: "dono" });
    await grantRole(handle.db, user.id, "member");
    await grantRole(handle.db, user.id, "caller");
    owner = user.id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template do link",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    gateway.postEvent.mockReset().mockImplementation(async () => `88800000000000${String(++posted).padStart(4, "0")}`);
  });

  /** Evento aberto pelo dono e a primeira publicação feita por um `EventEmbedService` com esse `PUBLIC_URL`. */
  async function publishWith(publicUrl: string | null, name: string): Promise<{ eventId: string; view: EmbedView }> {
    const created = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const opened = await events.transition(created.event.id, "open", owner);
    if (!opened.ok) throw new Error("não abriu");
    // Quem publica é o serviço real, com o `PUBLIC_URL` que o teste escolhe (o provider do módulo lê a mesma variável).
    const embeds = new EventEmbedService(events, signups, handle, gateway as unknown as EventsChannelGateway, timeline, publicUrl);
    await embeds.sync(created.event.id);
    const view = gateway.postEvent.mock.calls.at(-1)![0] as EmbedView;
    return { eventId: created.event.id, view };
  }

  it("com PUBLIC_URL em https: título com link e, por último, o botão Abrir no painel apontando para a página", async () => {
    const { eventId, view } = await publishWith(PAGE_ORIGIN, "Com link");
    expect(view.titleUrl).toBe(`${PAGE_ORIGIN}/eventos/${eventId}`);
    expect(view.buttons.at(-1)).toEqual({ url: `${PAGE_ORIGIN}/eventos/${eventId}`, label: "Abrir no painel" });
  });

  it("sem PUBLIC_URL: a mensagem sai sem link no título e sem botão de link", async () => {
    const { view } = await publishWith(null, "Sem link");
    expect(view.titleUrl).toBeUndefined();
    expect(view.buttons.some((b) => b.url !== undefined)).toBe(false);
  });

  it("com PUBLIC_URL em http: o link não sai, como se a variável não existisse", async () => {
    const { view } = await publishWith("http://localhost:3000", "Sem https");
    expect(view.titleUrl).toBeUndefined();
    expect(view.buttons.some((b) => b.url !== undefined)).toBe(false);
  });
});

