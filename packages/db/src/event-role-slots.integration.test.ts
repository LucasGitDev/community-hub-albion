import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyEventTransition,
  changeEventRoleSlots,
  createDb,
  createEvent,
  getLedgerBalance,
  insertLedgerEntry,
  joinEventRole,
  listEventFreeRoleSlots,
  listEventRoles,
  listEventSignups,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventEntryFee,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

/**
 * Vagas de role depois de criado o evento (TASK-091, ME1 a ME5) contra Postgres real, com duas conexões
 * para as corridas. O que estes testes provam e a leitura não prova: que cada estado aceito e recusado
 * é o que a regra diz, que a promoção sai em ordem sem tocar na espera de outra role, que a taxa não
 * gera lançamento, e que nenhuma interleaving com inscrição deixa a role com mais confirmados que vagas.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de vagas da role não podem ser pulados");

type State = "draft" | "open" | "closed" | "running" | "finished" | "cancelled" | "archived";

describe.skipIf(!baseUrl)("vagas da role com o evento já criado (TASK-091, Postgres real)", () => {
  let handle: DbHandle;
  let second: DbHandle;
  let templateId: string;
  let owner: string;
  let seq = 0;

  const user = async (buffunfa = 0n) => {
    const discordId = `91000000000000${String(++seq).padStart(4, "0")}`;
    const { id } = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `slots${seq}` });
    if (buffunfa > 0n) await insertLedgerEntry(handle.db, { userId: id, currency: "buffunfa", amount: buffunfa, kind: "adjustment", memo: "saldo do teste" });
    return id;
  };

  /** Evento criado no template (Tank 1, Healer 1) e levado ao estado pedido pelas transições reais. */
  const eventIn = async (state: State, entryFee = 0n) => {
    const created = await createEvent(handle.db, { templateId, name: `Vagas ${++seq}`, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    if (entryFee > 0n) await setEventEntryFee(handle.db, id, entryFee);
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
    return { id, slot: (name: string) => created.event.roles.find((r) => r.name === name)! };
  };

  const slotsOf = async (slotId: string) => (await handle.db.select({ slots: schema.eventRoleSlots.slots }).from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.id, slotId)))[0]!.slots;

  const signupsIn = async (eventId: string, slotId: string) => (await listEventSignups(handle.db, eventId)).filter((s) => s.slotId === slotId);

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_db_role_slots`;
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
      name: "Template das vagas",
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

  describe("estado", () => {
    it.each([
      ["rascunho", "draft"],
      ["aberto", "open"],
      ["fechado", "closed"],
      ["em andamento", "running"],
    ] as const)("aceita a mudança com o evento %s", async (_nome, state) => {
      const { id, slot } = await eventIn(state);
      const tank = slot("Tank");
      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 3 });
      expect(result).toMatchObject({ ok: true, changed: true, before: 1, after: 3 });
      expect(await slotsOf(tank.id)).toBe(3);
    });

    it.each([
      ["finalizado", "finished", "finished"],
      ["cancelado", "cancelled", "cancelled"],
      ["arquivado", "archived", "archived"],
    ] as const)("recusa a mudança com o evento %s e não grava nada", async (_nome, state, status) => {
      const { id, slot } = await eventIn(state);
      const tank = slot("Tank");
      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 5 });
      expect(result).toEqual({ ok: false, reason: "not_editable", status });
      expect(await slotsOf(tank.id)).toBe(1);
    });

    it("role de outro evento não é encontrada por este evento", async () => {
      const a = await eventIn("open");
      const b = await eventIn("open");
      const result = await changeEventRoleSlots(handle.db, { eventId: a.id, slotId: b.slot("Tank").id, slots: 2 });
      expect(result).toEqual({ ok: false, reason: "unknown_role" });
      expect(await slotsOf(b.slot("Tank").id)).toBe(1);
    });

    it("evento inexistente é not_found", async () => {
      const { slot } = await eventIn("open");
      const result = await changeEventRoleSlots(handle.db, { eventId: "00000000-0000-4000-8000-000000000000", slotId: slot("Tank").id, slots: 2 });
      expect(result).toEqual({ ok: false, reason: "not_found" });
    });
  });

  describe("redução (ME3)", () => {
    it("reduzir até o exato número de confirmados passa; um abaixo recusa e nada muda", async () => {
      const { id, slot } = await eventIn("draft");
      const tank = slot("Tank");
      await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 4 });
      await applyEventTransition(handle.db, id, "open");
      for (let i = 0; i < 3; i++) expect((await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id })).ok).toBe(true);

      const abaixo = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
      expect(abaixo).toEqual({ ok: false, reason: "below_confirmed", roleName: "Tank", slots: 2, confirmed: 3 });
      expect(await slotsOf(tank.id)).toBe(4);
      expect(await signupsIn(id, tank.id)).toHaveLength(3);

      const exato = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 3 });
      expect(exato).toMatchObject({ ok: true, changed: true, before: 4, after: 3, promoted: [] });
      expect(await slotsOf(tank.id)).toBe(3);
    });

    it("mesmo valor não muda nada e volta changed=false", async () => {
      const { id, slot } = await eventIn("open");
      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: slot("Tank").id, slots: 1 });
      expect(result).toMatchObject({ ok: true, changed: false, before: 1, after: 1, promoted: [] });
    });
  });

  describe("aumento e promoção (ME4, ME5)", () => {
    it("aberto: aumentar em 2 com 3 na espera promove os 2 primeiros em ordem e renumera o terceiro para 1", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      const [a, b, c, d] = [await user(), await user(), await user(), await user()];
      expect((await joinEventRole(handle.db, { eventId: id, userId: a, slotId: tank.id })).ok).toBe(true);
      for (const u of [b, c, d]) expect((await joinEventRole(handle.db, { eventId: id, userId: u, slotId: tank.id })).ok).toBe(true);

      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 3 });
      expect(result).toMatchObject({ ok: true, changed: true, before: 1, after: 3 });
      if (!result.ok) throw new Error("recusou");
      expect(result.promoted.map((p) => p.userId)).toEqual([b, c]);
      expect(result.promoted.every((p) => p.status === "confirmed" && p.position === 0)).toBe(true);

      const rows = await signupsIn(id, tank.id);
      expect(rows.find((r) => r.userId === d)).toMatchObject({ status: "waitlist", position: 1 });
      expect(rows.filter((r) => r.status === "confirmed").map((r) => r.userId).sort()).toEqual([a, b, c].sort());
      expect(result.event.roles.find((r) => r.id === tank.id)?.slots).toBe(3);
    });

    it("não mexe na espera de outra role", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      const healer = slot("Healer");
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: healer.id });
      const healerWaiting = await user();
      await joinEventRole(handle.db, { eventId: id, userId: healerWaiting, slotId: healer.id });

      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
      expect(result).toMatchObject({ ok: true, changed: true, promoted: [expect.objectContaining({ slotId: tank.id })] });
      expect((await signupsIn(id, healer.id)).filter((r) => r.status === "waitlist")).toEqual([expect.objectContaining({ userId: healerWaiting, position: 1 })]);
    });

    it("fechado também promove", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      const late = await user();
      expect((await joinEventRole(handle.db, { eventId: id, userId: late, slotId: tank.id })).ok).toBe(true);
      expect((await applyEventTransition(handle.db, id, "closed")).ok).toBe(true);
      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
      expect(result).toMatchObject({ ok: true, promoted: [expect.objectContaining({ userId: late, status: "confirmed" })] });
    });

    it("em andamento não promove ninguém sozinho (ME5), a vaga nova fica livre", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      const waiting = await user();
      await joinEventRole(handle.db, { eventId: id, userId: waiting, slotId: tank.id });
      const started = await applyEventTransition(handle.db, id, "running");
      expect(started.ok).toBe(true);

      const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
      expect(result).toMatchObject({ ok: true, changed: true, before: 1, after: 2, promoted: [] });
      expect(await signupsIn(id, tank.id)).toContainEqual(expect.objectContaining({ userId: waiting, status: "waitlist", position: 1 }));
    });
  });

  it("vaga aberta com o evento em andamento aparece na pergunta da call (ME5, PE7)", async () => {
    const { id, slot } = await eventIn("open");
    const tank = slot("Tank");
    await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
    expect((await applyEventTransition(handle.db, id, "running")).ok).toBe(true);
    expect((await listEventFreeRoleSlots(handle.db, id)).map((r) => r.name)).not.toContain("Tank");

    const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
    expect(result).toMatchObject({ ok: true, promoted: [] });
    expect(await listEventFreeRoleSlots(handle.db, id)).toContainEqual({ id: tank.id, name: "Tank", free: 1 });
  });

  it("taxa paga não gera lançamento novo e o saldo fica igual (a espera já pagou)", async () => {
    const { id, slot } = await eventIn("open", 30n);
    const tank = slot("Tank");
    const a = await user(100n);
    const b = await user(100n);
    expect((await joinEventRole(handle.db, { eventId: id, userId: a, slotId: tank.id })).ok).toBe(true);
    const joined = await joinEventRole(handle.db, { eventId: id, userId: b, slotId: tank.id });
    expect(joined).toMatchObject({ ok: true, signup: { status: "waitlist" }, charged: 30n });
    expect(await getLedgerBalance(handle.db, b, "buffunfa")).toBe(70n);

    const [{ before }] = await handle.db.select({ before: count() }).from(schema.ledgerEntries);
    const result = await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
    expect(result).toMatchObject({ ok: true, promoted: [expect.objectContaining({ userId: b })] });
    const [{ after }] = await handle.db.select({ after: count() }).from(schema.ledgerEntries);
    expect(after).toBe(before);
    expect(await getLedgerBalance(handle.db, b, "buffunfa")).toBe(70n);
  });

  describe("corrida com inscrição, duas conexões (AC5)", () => {
    const RUNS = 8;

    /** Invariante: nunca mais confirmados que vagas, e com vaga livre a espera não pode existir (aberto). */
    async function assertRoleSane(eventId: string, slotId: string) {
      const rows = await signupsIn(eventId, slotId);
      const slots = await slotsOf(slotId);
      const confirmed = rows.filter((r) => r.status === "confirmed").length;
      const waiting = rows.filter((r) => r.status === "waitlist").length;
      expect(confirmed).toBeLessThanOrEqual(slots);
      if (waiting > 0) expect(confirmed).toBe(slots);
    }

    /**
     * Determinístico: a inscrição fica **em voo** (trava o evento, insere o confirmado e espera antes de
     * commitar), enquanto a redução chega pela outra conexão. Com a trava da redução, ela tem de esperar
     * o commit e então enxergar 2 confirmados. Sem a trava, lê 1, reduz para 1 e o commit da inscrição
     * deixa 2 confirmados numa vaga só. Os sorteios acima quase nunca caem nessa janela.
     */
    it("redução espera a inscrição em voo: nunca deixa 2 confirmados numa vaga só (determinístico)", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
      expect((await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id })).ok).toBe(true);
      const late = await user();

      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const inFlight = handle.db.transaction(async (tx) => {
        await tx.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.id, id)).for("update");
        await tx.insert(schema.eventSignups).values({ eventId: id, userId: late, slotId: tank.id, roleName: "Tank", status: "confirmed", position: 0, createdAt: new Date(), updatedAt: new Date() });
        await gate;
      });
      await new Promise((r) => setTimeout(r, 200));

      let reduceReturned = false;
      const reducing = changeEventRoleSlots(second.db, { eventId: id, slotId: tank.id, slots: 1 }).then((r) => {
        reduceReturned = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 300));
      // Com a trava, a redução ainda está parada esperando a inscrição. Sem ela, já teria voltado.
      expect(reduceReturned).toBe(false);

      release();
      await inFlight;
      expect(await reducing).toMatchObject({ ok: false, reason: "below_confirmed", confirmed: 2, slots: 1 });
      expect(await slotsOf(tank.id)).toBe(2);
      await assertRoleSane(id, tank.id);
    });

    it("reduzir junto com inscrição: sempre sai com confirmados <= vagas", async () => {
      for (let i = 0; i < RUNS; i++) {
        const { id, slot } = await eventIn("open");
        const tank = slot("Tank");
        await changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 });
        await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
        const [reduce, join] = await Promise.all([
          changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 1 }),
          joinEventRole(second.db, { eventId: id, userId: await user(), slotId: tank.id }),
        ]);
        expect(reduce.ok || reduce.reason === "below_confirmed").toBe(true);
        expect(join.ok).toBe(true);
        await assertRoleSane(id, tank.id);
      }
    });

    it("aumentar junto com inscrição: sempre sai sem vaga livre com espera", async () => {
      for (let i = 0; i < RUNS; i++) {
        const { id, slot } = await eventIn("open");
        const tank = slot("Tank");
        await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
        await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
        const [grow, join] = await Promise.all([
          changeEventRoleSlots(handle.db, { eventId: id, slotId: tank.id, slots: 2 }),
          joinEventRole(second.db, { eventId: id, userId: await user(), slotId: tank.id }),
        ]);
        expect(grow.ok).toBe(true);
        expect(join.ok).toBe(true);
        await assertRoleSane(id, tank.id);
      }
    });
  });
});
