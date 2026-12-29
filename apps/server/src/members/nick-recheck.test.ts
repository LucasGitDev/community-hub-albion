import { SchedulerRegistry } from "@nestjs/schedule";
import { createDb, runMigrations, schema, upsertUserByDiscordId, getNickStatus, type DbHandle } from "@albion-hub/db";
import type { AlbionLookupResult } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { NickRecheckScheduler, NICK_RECHECK_ROUTINE, type NickRecheckTiming } from "./nick-recheck.scheduler.js";
import { NickRecheckService } from "./nick-recheck.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: passada diária de nick não pode ser pulada");

const checkedAt = "2026-09-15T00:00:00.000Z";
const found = (name: string): AlbionLookupResult => ({ status: "found", region: "americas", playerId: "p", name, guildName: null, checkedAt });
const unavailable: AlbionLookupResult = { status: "unavailable", region: "americas", checkedAt };
const notFound: AlbionLookupResult = { status: "not_found", region: "americas", checkedAt };

/** Relógio de Brasília: 2026-01-10 às 05:00 é 08:00 UTC. A passada diária roda às 5h, depois da limpeza das 4h. */
const SEVEN_AM_BRASILIA_UTC = Date.UTC(2026, 0, 10, 8, 0, 0);

function timing(over: Partial<NickRecheckTiming> = {}): NickRecheckTiming {
  return { clock: () => new Date(SEVEN_AM_BRASILIA_UTC), sleep: vi.fn(async () => undefined), pauseMs: 1_500, bootDelayMs: 180_000, tickMs: 300_000, ...over };
}

describe.skipIf(!baseUrl)("passada diária de conferência do nick no Albion (TASK-118, item 6)", () => {
  let handle: DbHandle;
  let seq = 0;
  const timeline = new FakeTimelinePublisher();
  const albion = { lookup: vi.fn<(nick: string) => Promise<AlbionLookupResult>>() };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_nick_recheck`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  beforeEach(async () => {
    timeline.clear();
    albion.lookup.mockReset().mockResolvedValue({ status: "disabled" });
    // O banco é do arquivo inteiro: quem sobrou de outro teste sai da guild, para a passada ver só o deste teste.
    await handle.db.update(schema.users).set({ leftGuildAt: new Date() });
  });

  async function member(gameNick: string | null, opts: { banned?: boolean } = {}) {
    seq++;
    const discordId = `56000000000000${String(seq).padStart(4, "0")}`;
    const u = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `r${seq}` });
    await handle.db.update(schema.users).set({ gameNick, leftGuildAt: null, bannedAt: opts.banned ? new Date() : null, banReason: opts.banned ? "teste" : null }).where(eq(schema.users.id, u.id));
    return u;
  }

  const passOf = (t = timing()) => new NickRecheckService(handle, albion, new NickCorrectionService(handle, timeline), t);

  it("corrige a grafia de quem está na guild, pula quem saiu e quem não tem nick", async () => {
    const a = await member("erijj");
    const gone = await member("saiu7");
    await member(null);
    await handle.db.update(schema.users).set({ leftGuildAt: new Date() }).where(eq(schema.users.id, gone.id));
    albion.lookup.mockImplementation(async (nick) => (nick === "erijj" ? found("Erijj") : notFound));

    const summary = await passOf().runPass();
    expect(summary).toMatchObject({ skipped: null, checked: 1, corrected: 1, stopped: false });
    expect(albion.lookup.mock.calls.map(([n]) => n)).toEqual(["erijj"]);
    expect((await getNickStatus(handle.db, a.id)).gameNick).toBe("Erijj");
    expect(timeline.only("account.nick_corrected")).toBeDefined();
  });

  it("banido entra na passada: corrige o banco", async () => {
    const b = await member("bannedx", { banned: true });
    albion.lookup.mockResolvedValue(found("Bannedx"));
    await passOf().runPass();
    expect((await getNickStatus(handle.db, b.id)).gameNick).toBe("Bannedx");
  });

  it("API desligada: não faz nenhuma consulta além da primeira, que confirma que está desligada", async () => {
    await member("desligado1");
    await member("desligado2");
    albion.lookup.mockResolvedValue({ status: "disabled" });
    const summary = await passOf().runPass();
    expect(summary).toEqual({ skipped: "disabled" });
    expect(albion.lookup).toHaveBeenCalledTimes(1);
  });

  it("falha no meio não para a passada: quem vem depois é conferido", async () => {
    const first = await member("falha1");
    const second = await member("depois1");
    albion.lookup.mockImplementation(async (nick) => {
      if (nick === "falha1") throw new Error("boom");
      return found("Depois1");
    });
    const summary = await passOf().runPass();
    expect(summary).toMatchObject({ checked: 1, corrected: 1 });
    expect((await getNickStatus(handle.db, second.id)).gameNick).toBe("Depois1");
    expect((await getNickStatus(handle.db, first.id)).gameNick).toBe("falha1");
  });

  it("disjuntor: cinco indisponíveis seguidas param a passada; a sexta não é consultada", async () => {
    for (let i = 0; i < 7; i++) await member(`disj${i}x`);
    albion.lookup.mockResolvedValue(unavailable);
    const summary = await passOf().runPass();
    expect(albion.lookup).toHaveBeenCalledTimes(5);
    expect(summary).toMatchObject({ stopped: true, unavailable: 5 });
  });

  it("uma resposta no meio zera a sequência de indisponíveis", async () => {
    for (let i = 0; i < 9; i++) await member(`zera${i}x`);
    const answers: AlbionLookupResult[] = [unavailable, unavailable, unavailable, unavailable, notFound, unavailable, unavailable, unavailable, unavailable];
    albion.lookup.mockImplementation(async () => answers.shift() ?? notFound);
    const summary = await passOf().runPass();
    expect(summary).toMatchObject({ stopped: false });
    expect(albion.lookup).toHaveBeenCalledTimes(9);
  });

  it("pausa curta entre consultas, nunca depois da última", async () => {
    await member("pausa1x");
    await member("pausa2x");
    await member("pausa3x");
    albion.lookup.mockResolvedValue(notFound);
    const t = timing({ pauseMs: 1_500 });
    await passOf(t).runPass();
    expect(t.sleep).toHaveBeenCalledTimes(2);
    expect(t.sleep).toHaveBeenCalledWith(1_500);
  });

  it("nick de letras diferentes nunca é trocado pela passada", async () => {
    const u = await member("erijj7");
    albion.lookup.mockResolvedValue(found("Erijk7"));
    const summary = await passOf().runPass();
    expect(summary).toMatchObject({ corrected: 0 });
    expect((await getNickStatus(handle.db, u.id)).gameNick).toBe("erijj7");
  });
});

describe("agendamento da passada: horário, disparo do boot, sem sobreposição e parada (TASK-118, item 6)", () => {
  /** Passada falsa: quem chama vê quantas vezes ela rodou. */
  const pass = (impl?: () => Promise<unknown>) => vi.fn(impl ?? (async (): Promise<unknown> => ({ skipped: null })));
  const at = (h: number, m = 0) => Date.UTC(2026, 0, 10, h + 3, m, 0); // Brasília é UTC-3, sem horário de verão

  function build(t: Partial<NickRecheckTiming>, run: ReturnType<typeof pass>, registry = new SchedulerRegistry()) {
    return new NickRecheckScheduler({ runPass: run } as unknown as NickRecheckService, timing(t), registry);
  }

  it("a passada diária roda só depois das 5h de Brasília, uma vez por dia", async () => {
    vi.useFakeTimers({ now: new Date(at(4, 30)) });
    const run = pass();
    // Boot longe (abaixo do teto de 24 dias do setTimeout): não cai na janela de um dia que o teste percorre.
    const scheduler = build({ clock: () => new Date(Date.now()), bootDelayMs: 20 * 24 * 3_600_000, tickMs: 5 * 60_000 }, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(20 * 60_000); // 04:50: a limpeza já passou, a conferência ainda não
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1); // passou das 5h
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000); // mesmo dia
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
    vi.useRealTimers();
  });

  it("uma vez alguns minutos depois do boot, sem esperar o horário", async () => {
    vi.useFakeTimers({ now: new Date(at(12)) });
    const run = pass();
    const scheduler = build({ clock: () => new Date(Date.now()), bootDelayMs: 180_000 }, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(179_999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.stop();
    vi.useRealTimers();
  });

  it("não sobrepõe: um disparo enquanto a passada ainda roda é pulado", async () => {
    let now = new Date(at(4, 59));
    let release!: () => void;
    const run = pass(() => new Promise<unknown>((resolve) => (release = () => resolve({ skipped: null }))));
    const scheduler = build({ clock: () => now, bootDelayMs: 10 * 3_600_000 }, run);
    scheduler.start();
    now = new Date(at(5, 1)); // já passou das 5h
    const first = scheduler.tick();
    const second = await scheduler.tick();
    expect(second).toBeUndefined();
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it("start é idempotente: uma rotina só no registro e um boot só", async () => {
    vi.useFakeTimers({ now: new Date(at(12)) });
    const run = pass();
    const registry = new SchedulerRegistry();
    const scheduler = build({ clock: () => new Date(Date.now()), bootDelayMs: 1_000 }, run, registry);
    scheduler.start();
    scheduler.start();
    expect(registry.getIntervals()).toEqual([NICK_RECHECK_ROUTINE]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.stop();
    vi.useRealTimers();
  });

  it("no shutdown para a rotina e cancela o boot que ainda não disparou", async () => {
    vi.useFakeTimers({ now: new Date(at(12)) });
    const run = pass();
    const registry = new SchedulerRegistry();
    const scheduler = build({ clock: () => new Date(Date.now()), bootDelayMs: 1_000 }, run, registry);
    scheduler.start();
    scheduler.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(5 * 24 * 3_600_000);
    expect(run).not.toHaveBeenCalled();
    expect(registry.getIntervals()).toEqual([]);
    vi.useRealTimers();
  });

  it("passada que falha vai para o log e a do dia seguinte roda", async () => {
    vi.useFakeTimers({ now: new Date(at(4, 59)) });
    const run = pass();
    run.mockRejectedValueOnce(new Error("passada quebrou"));
    const scheduler = build({ clock: () => new Date(Date.now()), bootDelayMs: 20 * 24 * 3_600_000 }, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000); // o tique de 5 min cai em 05:04: a primeira passada quebra
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
    vi.useRealTimers();
  });
});
