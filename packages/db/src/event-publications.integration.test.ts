import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  createEvent,
  deleteEventPublication,
  findEventPublication,
  insertEventPublication,
  listEventPublications,
  listEventRoles,
  replaceEventPublicationMessage,
  runMigrations,
  saveEventTemplate,
  schema,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: as publicações do evento não podem ser puladas");

describe.skipIf(!baseUrl)("publicações extras do embed (TASK-062, Postgres real)", () => {
  let handle: DbHandle;
  let owner: string;
  let templateId: string;

  const event = async (name: string) => {
    const result = await createEvent(handle.db, { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!result.ok) throw new Error(result.reason);
    return result.event.id;
  };
  const publish = (eventId: string, channelId: string, messageId: string) => insertEventPublication(handle.db, { eventId, channelId, messageId, publishedBy: owner });

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_event_publications`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    owner = (await upsertUserByDiscordId(handle.db, { discordId: "770000000000000001", discordUsername: "pub" })).id;
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template das publicações",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: roles[0]!.id, slots: 5, buffunfaMin: 0n, buffunfaMax: 0n }],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("grava uma por canal: a segunda no mesmo canal devolve null e não sobrescreve", async () => {
    const eventId = await event("Uma por canal");
    expect(await publish(eventId, "c1", "m1")).toMatchObject({ eventId, channelId: "c1", messageId: "m1", publishedBy: owner });
    expect(await publish(eventId, "c1", "m2")).toBeNull();
    expect(await publish(eventId, "c2", "m3")).toMatchObject({ messageId: "m3" });
    expect((await listEventPublications(handle.db, eventId)).map((p) => [p.channelId, p.messageId])).toEqual([["c1", "m1"], ["c2", "m3"]]);
    // O mesmo canal em outro evento é outra publicação.
    expect(await publish(await event("Outro evento"), "c1", "m4")).not.toBeNull();
  });

  it("duas gravações ao mesmo tempo deixam exatamente uma linha", async () => {
    const eventId = await event("Corrida");
    const results = await Promise.all([publish(eventId, "c1", "a"), publish(eventId, "c1", "b")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await listEventPublications(handle.db, eventId)).toHaveLength(1);
  });

  it("trocar e apagar são condicionais à mensagem lida", async () => {
    const eventId = await event("Condicional");
    const row = (await publish(eventId, "c1", "velha"))!;
    expect(await replaceEventPublicationMessage(handle.db, row.id, "velha", "nova")).toMatchObject({ messageId: "nova" });
    expect(await replaceEventPublicationMessage(handle.db, row.id, "velha", "outra")).toBeNull();
    await deleteEventPublication(handle.db, row.id, "velha");
    expect(await findEventPublication(handle.db, eventId, "c1")).toMatchObject({ messageId: "nova" });
    await deleteEventPublication(handle.db, row.id, "nova");
    expect(await findEventPublication(handle.db, eventId, "c1")).toBeNull();
  });

  it("apagar o evento leva as publicações junto", async () => {
    const eventId = await event("Cascata");
    await publish(eventId, "c1", "m1");
    await handle.db.delete(schema.eventOwnerHistory).where(eq(schema.eventOwnerHistory.eventId, eventId));
    await handle.db.delete(schema.events).where(eq(schema.events.id, eventId));
    expect(await listEventPublications(handle.db, eventId)).toEqual([]);
  });
});
