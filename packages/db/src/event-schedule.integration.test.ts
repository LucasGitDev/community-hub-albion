import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyEventTransition,
  changeEventSchedule,
  closeDueEvents,
  createDb,
  createEvent,
  getEvent,
  insertLedgerEntry,
  joinEventRole,
  listEventRoles,
  listEventSignups,
  reopenEvent,
  runMigrations,
  saveEventTemplate,
  schema,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

/**
 * Horário do evento e reabertura de inscrições (TASK-094, ME7) contra Postgres real, com duas conexões
 * para as corridas. Relógio controlado pelo parâmetro `at`/`now`: nada aqui depende da hora da máquina.
 * As corridas usam uma transação de teste que segura a trava da linha, para o outro lado esperar de
 * verdade, em vez de torcer para cair numa ordem.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de horário do evento não podem ser pulados");

const T = (iso: string) => new Date(iso);
/** "Agora" dos testes: antes do fechamento e do início dos eventos criados aqui. */
const NOW = T("2030-05-01T19:00:00.000Z");
const CLOSE = T("2030-05-01T21:00:00.000Z");
const START = T("2030-05-01T22:00:00.000Z");

type State = "draft" | "open" | "closed" | "running" | "finished" | "cancelled" | "archived";

describe.skipIf(!baseUrl)("horário do evento e reabertura (TASK-094, Postgres real)", () => {
  let handle: DbHandle;
  let second: DbHandle;
  let templateId: string;
  let owner: string;
  let seq = 0;

  const user = async (buffunfa = 0n) => {
    const discordId = `94000000000000${String(++seq).padStart(4, "0")}`;
    const { id } = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `sched${seq}` });
    if (buffunfa > 0n) await insertLedgerEntry(handle.db, { userId: id, currency: "buffunfa", amount: buffunfa, kind: "adjustment", memo: "saldo do teste" });
    return id;
  };

  /** Evento do template (Tank 1, Healer 1) levado ao estado pedido pelas transições reais. */
  const eventIn = async (state: State, times: { startsAt?: Date | null; signupsCloseAt?: Date | null } = {}, entryFee = 0n) => {
    const created = await createEvent(handle.db, {
      templateId,
      name: `Horário ${++seq}`,
      description: null,
      startsAt: times.startsAt ?? null,
      signupsCloseAt: times.signupsCloseAt ?? null,
      ownerUserId: owner,
      createdBy: owner,
    });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    if (entryFee > 0n) await handle.db.update(schema.events).set({ entryFee }).where(eq(schema.events.id, id));
    const steps: Partial<Record<State, string[]>> = {
      draft: [],
      open: ["open"],
      closed: ["open", "closed"],
      running: ["open", "running"],
      finished: ["open", "running", "finished"],
      cancelled: ["cancelled"],
      archived: ["open", "running", "finished", "archived"],
    };
    for (const step of steps[state]!) {
      const moved = await applyEventTransition(handle.db, id, step as Parameters<typeof applyEventTransition>[2]);
      if (!moved.ok) throw new Error(`não chegou em ${state}: ${step}`);
    }
    const tank = created.event.roles.find((r) => r.name === "Tank")!.id;
    const healer = created.event.roles.find((r) => r.name === "Healer")!.id;
    return { id, tank, healer };
  };

  const eventRow = async (id: string) => (await handle.db.select().from(schema.events).where(eq(schema.events.id, id)))[0]!;
  const ledgerRowsOf = async (userId: string) => (await handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.userId, userId))).length;
  const statusesOf = async (id: string) => (await listEventSignups(handle.db, id)).map((s) => `${s.roleName}:${s.status}:${s.position}`).sort();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_db_event_schedule`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    second = createDb(target.toString());

    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template do horário",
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
    owner = await user();
  }, 60_000);

  afterAll(async () => {
    await second?.close();
    await handle?.close();
  });

  describe("editar início e fechamento", () => {
    it.each(["draft", "open", "closed"] as const)("muda os dois campos sozinhos ou juntos em %s", async (state) => {
      const { id } = await eventIn(state, { startsAt: START, signupsCloseAt: CLOSE });
      const onlyStart = await changeEventSchedule(handle.db, id, { startsAt: T("2030-05-01T23:00:00.000Z") });
      expect(onlyStart.ok).toBe(true);
      const onlyClose = await changeEventSchedule(handle.db, id, { signupsCloseAt: T("2030-05-01T20:30:00.000Z") });
      expect(onlyClose.ok).toBe(true);
      const both = await changeEventSchedule(handle.db, id, { startsAt: START, signupsCloseAt: CLOSE });
      expect(both.ok).toBe(true);
      if (!both.ok) return;
      expect(both.edit.after.startsAt).toEqual(START);
      expect(both.edit.after.signupsCloseAt).toEqual(CLOSE);
      expect((await eventRow(id)).status).toBe(state);
    });

    it("limpa um horário com null e deixa o outro como estava", async () => {
      const { id } = await eventIn("draft", { startsAt: START, signupsCloseAt: CLOSE });
      const cleared = await changeEventSchedule(handle.db, id, { signupsCloseAt: null });
      expect(cleared.ok && cleared.edit.after).toEqual({ name: expect.any(String), description: null, entryFee: 0n, startsAt: START, signupsCloseAt: null });
      const row = await eventRow(id);
      expect(row.startsAt).toEqual(START);
      expect(row.signupsCloseAt).toBeNull();
    });

    it("devolve antes e depois de cada horário para a timeline (ME8)", async () => {
      const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
      const result = await changeEventSchedule(handle.db, id, { startsAt: T("2030-05-01T23:00:00.000Z") });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.edit.before.startsAt).toEqual(START);
      expect(result.edit.before.signupsCloseAt).toEqual(CLOSE);
      expect(result.edit.after.startsAt).toEqual(T("2030-05-01T23:00:00.000Z"));
      expect(result.edit.event.startsAt).toBe("2030-05-01T23:00:00.000Z");
    });

    it.each(["running", "finished", "cancelled", "archived"] as const)("recusa em %s, dizendo o estado", async (state) => {
      const { id } = await eventIn(state, { startsAt: START, signupsCloseAt: CLOSE });
      const result = await changeEventSchedule(handle.db, id, { startsAt: T("2031-01-01T00:00:00.000Z") });
      expect(result).toEqual({ ok: false, reason: "not_editable", status: state });
      expect((await eventRow(id)).startsAt).toEqual(START);
    });

    it("confere a ordem com o valor gravado quando só um campo vem", async () => {
      const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
      // Início antes do fechamento gravado: recusa, mesmo que o fechamento novo esteja na mão.
      expect(await changeEventSchedule(handle.db, id, { startsAt: T("2030-05-01T20:30:00.000Z") })).toEqual({ ok: false, reason: "order" });
      // Fechamento depois do início gravado: recusa.
      expect(await changeEventSchedule(handle.db, id, { signupsCloseAt: T("2030-05-01T23:00:00.000Z") })).toEqual({ ok: false, reason: "order" });
      // Fechar exatamente no início é aceito, como na criação.
      expect((await changeEventSchedule(handle.db, id, { signupsCloseAt: START })).ok).toBe(true);
      expect((await eventRow(id)).signupsCloseAt).toEqual(START);
    });

    it("antecipar o fechamento para um horário já passado não fecha na hora: o agendador fecha no próximo tick", async () => {
      const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
      const moved = await changeEventSchedule(handle.db, id, { signupsCloseAt: T("2030-05-01T18:00:00.000Z") });
      expect(moved.ok).toBe(true);
      expect((await eventRow(id)).status).toBe("open");
      const closed = await closeDueEvents(handle.db, NOW);
      expect(closed.map((e) => e.id)).toContain(id);
      expect((await eventRow(id)).status).toBe("closed");
    });
  });

  describe("reabrir inscrições fechadas", () => {
    it.each(["draft", "open", "running", "finished", "cancelled", "archived"] as const)("recusa de %s, dizendo o estado", async (state) => {
      const { id } = await eventIn(state, { startsAt: START, signupsCloseAt: CLOSE });
      expect(await reopenEvent(handle.db, id, { at: NOW })).toEqual({ ok: false, reason: "not_closed", status: state });
    });

    it("mantém confirmados, espera e taxas pagas: nada é cobrado nem devolvido", async () => {
      const { id, tank } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE }, 20n);
      const ana = await user(100n);
      const bia = await user(100n);
      expect(await joinEventRole(handle.db, { eventId: id, userId: ana, slotId: tank, at: NOW })).toMatchObject({ ok: true, charged: 20n });
      expect(await joinEventRole(handle.db, { eventId: id, userId: bia, slotId: tank, at: NOW })).toMatchObject({ ok: true, charged: 20n });
      expect(await applyEventTransition(handle.db, id, "closed", { at: NOW })).toMatchObject({ ok: true });
      const before = { signups: await statusesOf(id), anaRows: await ledgerRowsOf(ana), biaRows: await ledgerRowsOf(bia) };

      const reopened = await reopenEvent(handle.db, id, { at: NOW });
      expect(reopened.ok).toBe(true);
      expect((await eventRow(id)).status).toBe("open");
      expect(await statusesOf(id)).toEqual(before.signups);
      expect(await ledgerRowsOf(ana)).toBe(before.anaRows);
      expect(await ledgerRowsOf(bia)).toBe(before.biaRows);
    });

    it("zera o carimbo de fechamento, sem herdar o antigo", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      expect((await eventRow(id)).closedAt).not.toBeNull();
      await reopenEvent(handle.db, id, { at: NOW });
      expect((await eventRow(id)).closedAt).toBeNull();
    });

    it("fechamento já passado recusa quando nenhum horário novo vem na chamada; com horário novo ou nenhum, reabre na mesma transação", async () => {
      // Fechamento 21:00, agora 21:30: já passou.
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      const late = T("2030-05-01T21:30:00.000Z");
      expect(await reopenEvent(handle.db, id, { at: late })).toEqual({ ok: false, reason: "closing_passed" });
      expect((await eventRow(id)).status).toBe("closed");

      expect((await reopenEvent(handle.db, id, { at: late, signupsCloseAt: T("2030-05-01T21:45:00.000Z") })).ok).toBe(true);
      expect((await eventRow(id)).status).toBe("open");
      expect((await eventRow(id)).signupsCloseAt).toEqual(T("2030-05-01T21:45:00.000Z"));
    });

    it("sem horário de fechamento reabre mesmo com o início próximo, e limpar o fechamento passado é aceito na mesma chamada", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      const late = T("2030-05-01T21:30:00.000Z");
      const cleared = await reopenEvent(handle.db, id, { at: late, signupsCloseAt: null });
      expect(cleared.ok).toBe(true);
      if (cleared.ok) expect(cleared.after).toEqual({ startsAt: START, signupsCloseAt: null });
      expect((await eventRow(id)).signupsCloseAt).toBeNull();
    });

    it("início já passado recusa a reabertura: só dá para reabrir antes do início", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: null });
      expect(await reopenEvent(handle.db, id, { at: T("2030-05-01T22:30:00.000Z") })).toEqual({ ok: false, reason: "started" });
      // Mudar o início para depois, na mesma chamada, libera.
      const moved = await reopenEvent(handle.db, id, { at: T("2030-05-01T22:30:00.000Z"), startsAt: T("2030-05-01T23:30:00.000Z") });
      expect(moved.ok).toBe(true);
    });

    it("ordem entre fechamento e início também vale na reabertura", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      expect(await reopenEvent(handle.db, id, { at: NOW, signupsCloseAt: T("2030-05-01T23:00:00.000Z") })).toEqual({ ok: false, reason: "order" });
      expect((await eventRow(id)).status).toBe("closed");
    });

    it("a reabertura promove a espera de vaga livre em ordem e sem cobrar, como a abertura de vaga já faz", async () => {
      const { id, tank } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE }, 20n);
      const ana = await user(100n);
      const bia = await user(100n);
      const caio = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: ana, slotId: tank, at: NOW });
      await joinEventRole(handle.db, { eventId: id, userId: bia, slotId: tank, at: NOW });
      await joinEventRole(handle.db, { eventId: id, userId: caio, slotId: tank, at: NOW });
      await applyEventTransition(handle.db, id, "closed", { at: NOW });
      // Vaga livre com espera formada: o caminho normal não deixa isso acontecer, então forja-se o estado.
      await handle.db.update(schema.eventRoleSlots).set({ slots: 2 }).where(eq(schema.eventRoleSlots.id, tank));
      const caioRows = await ledgerRowsOf(caio);

      const result = await reopenEvent(handle.db, id, { at: NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.promoted.map((p) => p.userId)).toEqual([bia]);
      expect(await ledgerRowsOf(caio)).toBe(caioRows);
      const rows = await listEventSignups(handle.db, id);
      expect(rows.find((s) => s.userId === caio)).toMatchObject({ status: "waitlist", position: 1 });
      expect(rows.find((s) => s.userId === bia)).toMatchObject({ status: "confirmed", position: 0 });
    });

    it("fechamento automático obedece ao horário novo: não fecha antes dele, fecha depois", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      expect((await reopenEvent(handle.db, id, { at: NOW, signupsCloseAt: T("2030-05-01T21:00:00.000Z") })).ok).toBe(true);
      expect((await closeDueEvents(handle.db, T("2030-05-01T20:59:00.000Z"))).map((e) => e.id)).not.toContain(id);
      expect((await eventRow(id)).status).toBe("open");
      expect((await closeDueEvents(handle.db, T("2030-05-01T21:00:00.000Z"))).map((e) => e.id)).toContain(id);
      expect((await eventRow(id)).status).toBe("closed");
    });
  });

  describe("corridas com trava real", () => {
    /** Espera até outra conexão estar bloqueada numa trava de linha (ou falha depois de 5s). */
    async function waitForLockWaiter(): Promise<void> {
      for (let i = 0; i < 100; i += 1) {
        const [row] = await handle.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`);
        if ((row?.n ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("ninguém esperou pela trava");
    }

    it("tick que leu o horário antigo não fecha depois que a edição gravou um horário novo", async () => {
      // Fechamento 18:30 já passou para o tick; a edição empurra para 21:30 (futuro, antes do início) enquanto o tick espera a trava.
      const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: T("2030-05-01T18:30:00.000Z") });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const holder = handle.db.transaction(async (tx) => {
        await tx.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.id, id)).for("update");
        await gate;
        await tx.update(schema.events).set({ signupsCloseAt: T("2030-05-01T21:30:00.000Z") }).where(eq(schema.events.id, id));
      });
      const tick = closeDueEvents(second.db, NOW);
      await waitForLockWaiter();
      release();
      await holder;
      expect((await tick).map((e) => e.id)).not.toContain(id);
      const row = await eventRow(id);
      expect(row.status).toBe("open");
      expect(row.signupsCloseAt).toEqual(T("2030-05-01T21:30:00.000Z"));
    });

    it("reabrir e iniciar juntos: um dos dois vence e o estado final é running, sem sobra de fechamento", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      const [reopened, started] = await Promise.all([reopenEvent(handle.db, id, { at: NOW }), applyEventTransition(second.db, id, "running", { at: NOW })]);
      expect(started.ok).toBe(true);
      // Iniciar vale de `closed` e de `open`, então a reabertura pode ter vencido antes; em qualquer ordem, o evento acaba rodando.
      if (!reopened.ok) expect(reopened.reason).toBe("not_closed");
      const row = await eventRow(id);
      expect(row.status).toBe("running");
      expect(row.startedAt).not.toBeNull();
      expect(row.closedAt).not.toBeNull();
    });

    it("reabrir e cancelar juntos: o evento acaba cancelado e nenhuma inscrição ativa sobra", async () => {
      const { id, tank } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
      const ana = await user();
      await joinEventRole(handle.db, { eventId: id, userId: ana, slotId: tank, at: NOW });
      await applyEventTransition(handle.db, id, "closed", { at: NOW });

      const [reopened, cancelled] = await Promise.all([
        reopenEvent(handle.db, id, { at: NOW }),
        applyEventTransition(second.db, id, "cancelled", { at: NOW, reason: "corrida" }),
      ]);
      expect(cancelled.ok).toBe(true);
      if (!reopened.ok) expect(reopened.reason).toBe("not_closed");
      expect((await eventRow(id)).status).toBe("cancelled");
      const active = (await listEventSignups(handle.db, id)).filter((s) => s.status === "confirmed" || s.status === "waitlist");
      expect(active).toEqual([]);
    });

    it("duas edições de horário juntas: uma passa e a outra recusa pela ordem com o valor que ficou", async () => {
      const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
      // Cada uma é válida sozinha contra o horário antigo; juntas, deixariam fechamento depois do início.
      const [closeEarlier, startEarlier] = await Promise.all([
        changeEventSchedule(handle.db, id, { signupsCloseAt: T("2030-05-01T18:00:00.000Z") }),
        changeEventSchedule(second.db, id, { startsAt: T("2030-05-01T17:00:00.000Z") }),
      ]);
      const outcomes = [closeEarlier.ok, startEarlier.ok].sort();
      expect(outcomes).toEqual([false, true]);
      const row = await eventRow(id);
      expect(row.signupsCloseAt!.getTime()).toBeLessThanOrEqual(row.startsAt!.getTime());
    });

    it("reabrir enquanto o agendador passa: o horário novo ainda no futuro não é fechado pelo tick", async () => {
      const { id } = await eventIn("closed", { startsAt: START, signupsCloseAt: CLOSE });
      const [reopened] = await Promise.all([reopenEvent(handle.db, id, { at: NOW, signupsCloseAt: T("2030-05-01T20:00:00.000Z") }), closeDueEvents(second.db, T("2030-05-01T19:30:00.000Z"))]);
      expect(reopened.ok).toBe(true);
      expect((await eventRow(id)).status).toBe("open");
    });
  });

  it("o horário novo gravado pela edição vale para quem o lê depois, sem estado em memória", async () => {
    const { id } = await eventIn("open", { startsAt: START, signupsCloseAt: CLOSE });
    await changeEventSchedule(handle.db, id, { signupsCloseAt: T("2030-05-01T20:00:00.000Z") });
    // Outra conexão (como um processo reiniciado) enxerga o horário gravado e fecha no tempo certo.
    expect((await closeDueEvents(second.db, T("2030-05-01T19:59:00.000Z"))).map((e) => e.id)).not.toContain(id);
    expect((await closeDueEvents(second.db, T("2030-05-01T20:00:00.000Z"))).map((e) => e.id)).toContain(id);
    expect((await getEvent(second.db, id))!.status).toBe("closed");
  });
});
