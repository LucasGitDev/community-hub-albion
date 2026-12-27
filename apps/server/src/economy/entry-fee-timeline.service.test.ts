import "reflect-metadata";
import { createDb, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { ENTRY_FEE_REFUND_REASONS } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventsService } from "../events/events.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EntryFeeTimelineService } from "./entry-fee-timeline.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: teste de devolução em lote não pode ser pulado");

describe.skipIf(!baseUrl)("devolução em lote na timeline (TASK-078, publicação a partir da transição)", () => {
  let handle: DbHandle;
  let timeline: FakeTimelinePublisher;
  let service: EntryFeeTimelineService;
  let events: EventsService;
  let owner: string;
  let membro: string;
  let outro: string;
  let templateId: string;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_entry_fee_timeline`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    timeline = new FakeTimelinePublisher();
    events = new EventsService(handle, timeline);
    service = new EntryFeeTimelineService(handle, events, timeline);
    owner = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000001", discordUsername: "owner" })).id;
    membro = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000002", discordUsername: "membro" })).id;
    outro = (await upsertUserByDiscordId(handle.db, { discordId: "750000000000000003", discordUsername: "outro" })).id;
    const roles = await listEventRoles(handle.db);
    const template = await saveEventTemplate(handle.db, {
      name: "Devolução",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: roles[0]!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!template.ok) throw new Error(template.reason);
    templateId = template.template.id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  /** Evento real, criado pelo serviço; o registro de criação é descartado para o teste ver só a devolução. */
  async function createdEvent(name: string) {
    const created = await events.create({ templateId, name, description: null, startsAt: null, signupsCloseAt: null }, owner);
    if (!created.ok) throw new Error(created.reason);
    timeline.clear();
    return created.event;
  }

  it("publica a devolução que a transição devolveu, sem ler lançamento nenhum do ledger", async () => {
    const event = await createdEvent("Cancelada sem ledger");
    // Nenhum lançamento existe: se o serviço ainda procurasse o estorno pelo memo, não publicaria nada.
    await service.onTransition({
      event,
      from: "open",
      to: "cancelled",
      transition: "cancel",
      actorUserId: owner,
      reason: "chuva",
      refunds: [
        { userId: membro, amount: 15n },
        { userId: outro, amount: 5n },
      ],
    });
    expect(timeline.only("economy.entry_fee_refunded")).toMatchObject({
      actor: { kind: "user", userId: owner },
      target: { name: "Cancelada sem ledger", id: event.id },
      amounts: [{ value: 20n, currency: "buffunfa", label: "Total devolvido" }],
      recordId: event.id,
      details: [{ name: "Motivo", value: ENTRY_FEE_REFUND_REASONS.cancelled }],
      list: { title: "Devolvidos", items: [expect.stringContaining("15 BUF"), expect.stringContaining("5 BUF")] },
    });
  });

  it("início publica com o motivo de quem ficou na espera, vindo da transição", async () => {
    const event = await createdEvent("Iniciada com espera");
    await service.onTransition({ event, from: "open", to: "running", transition: "start", actorUserId: owner, refunds: [{ userId: membro, amount: 7n }] });
    expect(timeline.only("economy.entry_fee_refunded")).toMatchObject({
      amounts: [{ value: 7n, currency: "buffunfa" }],
      details: [{ name: "Motivo", value: ENTRY_FEE_REFUND_REASONS.waitlisted }],
    });
  });

  it("transição sem devolução não publica nenhum registro de devolução", async () => {
    const event = await createdEvent("Sem devolução");
    await service.onTransition({ event, from: "open", to: "cancelled", transition: "cancel", actorUserId: owner, refunds: [] });
    await service.onTransition({ event, from: "open", to: "running", transition: "start", actorUserId: owner, refunds: [] });
    expect(timeline.entries).toEqual([]);
  });
});
