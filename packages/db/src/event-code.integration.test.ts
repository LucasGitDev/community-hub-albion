import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_CODE_DENYLIST, EVENT_CODE_PATTERN, EVENT_CODE_SPACE, eventCodeFromIndex } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_CODE_ATTEMPTS } from "./events-repo.js";
import {
  applyEventTransition,
  createDb,
  createEvent,
  getEvent,
  listEventRoles,
  runMigrations,
  saveEventTemplate,
  setEventEntryFee,
  setEventFee,
  transferEventOwner,
  updateEventDetails,
  upsertUserByDiscordId,
  type CreateEventInput,
  type DbHandle,
} from "./index.js";
import { migrationsFolder } from "./migrate.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do código de evento não podem ser pulados");

/** Banco próprio do arquivo, recriado vazio. */
async function freshDatabase(suffix: string): Promise<string> {
  const target = new URL(baseUrl!);
  const name = `${target.pathname.slice(1)}_${suffix}`;
  target.pathname = `/${name}`;
  const admin = createDb(baseUrl!, { max: 1 });
  await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
  await admin.db.execute(sql.raw(`create database "${name}"`));
  await admin.close();
  return target.toString();
}

/** Um owner e um template com uma vaga: o mínimo para um evento existir. */
async function seed(handle: DbHandle) {
  // SQL direto: `databaseWithEvents` semeia um banco parado na 0029, e o insert do Drizzle cita toda coluna do schema atual.
  const [user] = await handle.db.execute<{ id: string }>(sql`insert into users (discord_id, discord_username) values ('7700000000000001', 'dono') returning id`);
  const owner = user!.id;
  const roles = await listEventRoles(handle.db);
  const saved = await saveEventTemplate(handle.db, {
    name: "Template do código",
    description: null,
    minPartySize: 1,
    maxPartySize: null,
    active: true,
    roles: [{ roleId: roles[0]!.id, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n }],
  });
  if (!saved.ok) throw new Error(saved.reason);
  return { owner, templateId: saved.template.id };
}

describe.skipIf(!baseUrl)("código do evento (TASK-061, Postgres real)", () => {
  let handle: DbHandle;
  let input: CreateEventInput;

  const create = async (name: string, generateCode?: () => string) => {
    const result = await createEvent(handle.db, { ...input, name }, { generateCode });
    if (!result.ok) throw new Error(result.reason);
    return result.event;
  };
  /** Devolve os códigos da fila, um por chamada, repetindo o último. */
  const sequence = (...codes: string[]) => {
    let calls = 0;
    const next = () => codes[Math.min(calls++, codes.length - 1)]!;
    return Object.assign(next, { calls: () => calls });
  };

  beforeAll(async () => {
    const url = await freshDatabase("event_code");
    await runMigrations(url);
    handle = createDb(url);
    const { owner, templateId } = await seed(handle);
    input = { templateId, name: "Evento", description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner };
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("todo evento criado sai com um código válido e diferente (AC#1, AC#2)", async () => {
    const codes: string[] = [];
    for (let i = 0; i < 30; i += 1) codes.push((await create(`Evento ${i}`)).code);
    expect(new Set(codes).size).toBe(30);
    for (const code of codes) {
      expect(code).toMatch(new RegExp(EVENT_CODE_PATTERN));
      expect(EVENT_CODE_DENYLIST).not.toContain(code);
    }
  });

  // Códigos fixos da lista negada: o sorteio nunca os devolve, então os 30 do teste anterior não colidem com eles.
  it("colisão sorteia outro código sem abortar a criação (AC#1)", async () => {
    const first = await create("Primeiro", sequence("C4C4"));
    const generator = sequence("C4C4", "C4C4", "C4G4");
    const second = await create("Segundo", generator);

    expect(first.code).toBe("C4C4");
    expect(second.code).toBe("C4G4");
    expect(generator.calls()).toBe(3);
    // A transação sobreviveu aos conflitos: vagas e histórico do segundo evento foram gravados.
    expect(second.roles).toHaveLength(1);
  });

  it("esgotadas as tentativas, falha com erro claro e não deixa evento pela metade", async () => {
    await create("Dono do código", sequence("K4C4"));
    const generator = sequence("K4C4");
    await expect(create("Sem código", generator)).rejects.toThrow(`Não consegui sortear um código livre para o evento em ${EVENT_CODE_ATTEMPTS} tentativas.`);
    expect(generator.calls()).toBe(EVENT_CODE_ATTEMPTS);
    const [row] = await handle.db.execute<{ total: number }>(sql`select count(*)::int as total from events where name = 'Sem código'`);
    expect(row!.total).toBe(0);
  });

  it("editar, trocar de dono e percorrer os estados não mexe no código (AC#1)", async () => {
    const event = await create("Imutável");
    const other = (await upsertUserByDiscordId(handle.db, { discordId: "7700000000000002", discordUsername: "outro" })).id;
    await updateEventDetails(handle.db, event.id, { name: "Renomeado", description: "nova" });
    await setEventFee(handle.db, event.id, { type: "fixed", value: 10n });
    await setEventEntryFee(handle.db, event.id, 5n);
    await transferEventOwner(handle.db, event.id, other, other);
    for (const to of ["open", "closed", "running", "finished", "archived"] as const) {
      const result = await applyEventTransition(handle.db, event.id, to);
      expect(result, to).toMatchObject({ ok: true, event: { code: event.code } });
    }
    expect((await getEvent(handle.db, event.id))!.code).toBe(event.code);
  });

  it("o banco recusa código fora do formato", async () => {
    for (const code of ["#A2A2", "a5a5", "O2A2"]) await expect(create("Formato", sequence(code))).rejects.toMatchObject({ cause: { constraint_name: "events_code_format" } });
  });
});

/**
 * Migration que preenche os eventos existentes (AC#3): sobe o banco até a anterior, insere eventos sem
 * código e só então aplica o resto.
 */
describe.skipIf(!baseUrl)("migration do código de evento (TASK-061, Postgres real)", () => {
  const capacity = EVENT_CODE_SPACE - EVENT_CODE_DENYLIST.length;
  let previous: string;

  beforeAll(async () => {
    previous = await mkdtemp(join(tmpdir(), "albion-migrations-"));
    await cp(migrationsFolder, previous, { recursive: true });
    const journalFile = join(previous, "meta/_journal.json");
    const journal = JSON.parse(await readFile(journalFile, "utf8")) as { entries: { idx: number }[] };
    await writeFile(journalFile, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx < 30) }));
  });

  afterAll(async () => {
    await rm(previous, { recursive: true, force: true });
  });

  /** Banco parado na 0029 com `total` eventos. */
  async function databaseWithEvents(suffix: string, total: number) {
    const url = await freshDatabase(suffix);
    const handle = createDb(url, { max: 1 });
    await migrate(handle.db, { migrationsFolder: previous });
    const { owner, templateId } = await seed(handle);
    await handle.db.execute(sql`
      insert into events (template_id, name, owner_user_id, created_at)
      select ${templateId}, 'Antigo ' || n, ${owner}, now() - (n || ' seconds')::interval from generate_series(1, ${sql.raw(String(total))}) as n`);
    return { url, handle };
  }

  it("preenche o espaço inteiro sem colisão nem código proibido, igual ao gerador", async () => {
    const { url, handle } = await databaseWithEvents("event_code_full", capacity);
    await runMigrations(url);
    const rows = await handle.db.execute<{ code: string }>(sql`select code from events`);
    await handle.close();

    const codes = rows.map((r) => r.code);
    const allowed = Array.from({ length: EVENT_CODE_SPACE }, (_, i) => eventCodeFromIndex(i)).filter((code) => !EVENT_CODE_DENYLIST.includes(code));
    expect(codes).toHaveLength(capacity);
    // Mesmo conjunto: distintos, no formato, sem proibidos e com a decodificação do SQL igual à do TS.
    expect(codes.toSorted()).toEqual(allowed.toSorted());
  }, 60_000);

  it("com mais eventos do que códigos, falha em voz alta e não altera nada", async () => {
    const { url, handle } = await databaseWithEvents("event_code_over", capacity + 1);
    await expect(runMigrations(url)).rejects.toMatchObject({ cause: { message: expect.stringContaining("mais eventos do que códigos") } });
    const columns = await handle.db.execute(sql`select 1 from information_schema.columns where table_name = 'events' and column_name = 'code'`);
    await handle.close();
    expect(columns).toHaveLength(0);
  }, 60_000);
});
