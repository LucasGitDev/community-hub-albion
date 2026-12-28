import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addLateEventSignup,
  applyEventTransition,
  banUser,
  closeVoiceSession,
  createDb,
  createEvent,
  getLedgerBalance,
  insertLedgerEntry,
  joinEventRole,
  leaveEvent,
  listEventPresence,
  listEventRoles,
  listAddCandidates,
  listEventSignups,
  listWaitlistAcceptCharges,
  moveEventSignup,
  openVoiceSession,
  removeEventSignup,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventEntryFee,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

/**
 * Inscrições com o evento em andamento contra Postgres real (TASK-093, PARTE 1).
 *
 * O que estes testes provam além da leitura do código: que trocar de role e aceitar da espera não
 * zeram a presença nem cobram taxa à toa; que cobrança e estorno acontecem no máximo uma vez por
 * lançamento, mesmo com clique duplo, disputa pela última vaga e tirar + readicionar; e que a
 * vaga liberada no meio da call não promove ninguém sozinha.
 */

const MIN = 60_000;
const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de inscrição em andamento não podem ser pulados");

describe.skipIf(!baseUrl)("inscrição com o evento em andamento (TASK-093, Postgres real)", () => {
  let handle: DbHandle;
  let templateId: string;
  let owner: string;
  let seq = 0;

  const user = async (buffunfa = 0n) => {
    const discordId = `93000000000000${String(++seq).padStart(4, "0")}`;
    const { id } = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `t93_${seq}` });
    if (buffunfa > 0n) await insertLedgerEntry(handle.db, { userId: id, currency: "buffunfa", amount: buffunfa, kind: "adjustment", memo: "saldo do teste" });
    return { id, discordId };
  };

  const balance = (userId: string) => getLedgerBalance(handle.db, userId, "buffunfa");

  const feeEntriesOf = async (userId: string) =>
    handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.userId, userId));

  const reversalCountOf = async (entryId: string) =>
    (await handle.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.reversalOf, entryId))).length;

  const signupOf = async (eventId: string, userId: string) => (await listEventSignups(handle.db, eventId)).filter((s) => s.userId === userId);

  /** O DTO não traz a taxa: quando o teste precisa saber qual lançamento a linha aponta, lê o banco. */
  const feeOf = async (signupId: string) => (await handle.db.select({ feeEntryId: schema.eventSignups.feeEntryId }).from(schema.eventSignups).where(eq(schema.eventSignups.id, signupId)))[0]!.feeEntryId;

  /** Evento com taxa, aberto, com as inscrições pedidas pelo caminho normal (taxa cobrada ao entrar). */
  const openEvent = async (entryFee: bigint, name: string) => {
    const created = await createEvent(handle.db, {
      templateId,
      name,
      description: null,
      startsAt: null,
      signupsCloseAt: null,
      ownerUserId: owner,
      createdBy: owner,
    });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    await setEventEntryFee(handle.db, id, entryFee);
    const opened = await applyEventTransition(handle.db, id, "open");
    if (!opened.ok) throw new Error("não abriu");
    return { id, tank: opened.event.roles.find((r) => r.name === "Tank")!.id, healer: opened.event.roles.find((r) => r.name === "Healer")!.id };
  };

  const start = async (eventId: string, at: Date, channelId?: string, startedAt?: Date) => {
    const running = await applyEventTransition(handle.db, eventId, "running", { at });
    if (!running.ok) throw new Error(`não iniciou: ${running.reason}`);
    if (channelId) {
      await setEventVoiceChannelId(handle.db, eventId, channelId);
      await handle.db.update(schema.events).set({ startedAt: startedAt ?? at }).where(eq(schema.events.id, eventId));
    }
    return running.event;
  };

  /** Sessão de voz fechada no canal, entre dois instantes. */
  const voice = async (discordUserId: string, channelId: string, from: Date, to: Date) => {
    const session = await openVoiceSession(handle.db, { discordUserId, channelId, at: from });
    await handle.db.update(schema.voiceSessions).set({ endedAt: to }).where(eq(schema.voiceSessions.id, session.id));
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_running_signup`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString(), { max: 10 });

    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template em andamento",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
    owner = (await user()).id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  describe("troca de role com o evento em andamento (item 1)", () => {
    it("confirmado troca de role sem cobrar, carrega a taxa e mantém a presença de quem entrou no meio", async () => {
      const channel = `swap-${++seq}`;
      const start0 = new Date("2026-05-01T20:00:00.000Z");
      const accept = new Date("2026-05-01T21:36:00.000Z"); // 80% de uma janela de 2 h
      const end = new Date("2026-05-01T22:00:00.000Z");
      const early = await user(100n);
      const late = await user(100n);
      const { id, tank, healer } = await openEvent(10n, "Troca em andamento");
      const joined = await joinEventRole(handle.db, { eventId: id, userId: early.id, slotId: tank });
      if (!joined.ok) throw new Error(joined.reason);
      await start(id, start0, channel, start0);
      const added = await addLateEventSignup(handle.db, { eventId: id, userId: late.id, slotId: healer, actorUserId: owner, at: accept });
      if (!added.ok) throw new Error(added.reason);
      const before = await balance(late.id);
      await voice(early.discordId, channel, start0, end);
      await voice(late.discordId, channel, start0, end);

      const moved = await moveEventSignup(handle.db, {
        eventId: id,
        userId: late.id,
        target: { kind: "role", slotId: tank },
        actorUserId: owner,
        at: new Date("2026-05-01T21:50:00.000Z"),
      });
      expect(moved.ok).toBe(false); // Tank já tem o early: lotada, e isso é o teste de lotação abaixo
      // Libera a Tank tirando o early (sem promoção: em andamento), e aí a troca passa.
      const removed = await removeEventSignup(handle.db, { eventId: id, userId: early.id, actorUserId: owner, at: accept });
      expect(removed.ok).toBe(true);
      const swapped = await moveEventSignup(handle.db, {
        eventId: id,
        userId: late.id,
        target: { kind: "role", slotId: tank },
        actorUserId: owner,
        at: new Date("2026-05-01T21:50:00.000Z"),
      });
      if (!swapped.ok) throw new Error(swapped.reason);
      expect(swapped.charged).toBeNull();
      expect(swapped.signup.roleName).toBe("Tank");
      expect(swapped.previous).toMatchObject({ roleName: "Healer", status: "confirmed" });
      expect(await balance(late.id)).toBe(before);

      const done = await applyEventTransition(handle.db, id, "finished", { at: end });
      if (!done.ok) throw new Error("não finalizou");
      const presence = (await listEventPresence(handle.db, id)).find((p) => p.discordUserId === late.discordId)!;
      // Presença desde o aceite (21:36), não desde o começo, mesmo depois da troca de role.
      expect(presence.presenceMs).toBe(24 * MIN);
    });

    it("troca de role com evento aberto ou fechado copia presence_from da linha antiga (em todos os estados)", async () => {
      const { id, tank, healer } = await openEvent(0n, "Copia presença");
      const member = await user();
      const joined = await joinEventRole(handle.db, { eventId: id, userId: member.id, slotId: healer });
      if (!joined.ok) throw new Error(joined.reason);
      const marked = new Date("2026-05-01T19:00:00.000Z");
      await handle.db.update(schema.eventSignups).set({ presenceFrom: marked }).where(eq(schema.eventSignups.id, joined.signup.id));
      const moved = await moveEventSignup(handle.db, { eventId: id, userId: member.id, target: { kind: "role", slotId: tank }, actorUserId: owner });
      if (!moved.ok) throw new Error(moved.reason);
      const [row] = await handle.db.select().from(schema.eventSignups).where(eq(schema.eventSignups.id, moved.signup.id));
      expect(row!.presenceFrom?.toISOString()).toBe(marked.toISOString());
    });

    it("trocar para role lotada é recusado com o evento em andamento", async () => {
      const { id, tank, healer } = await openEvent(0n, "Lotada em andamento");
      const a = await user();
      const b = await user();
      expect((await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: tank })).ok).toBe(true);
      expect((await joinEventRole(handle.db, { eventId: id, userId: b.id, slotId: healer })).ok).toBe(true);
      await start(id, new Date("2026-05-02T20:00:00.000Z"));
      const result = await moveEventSignup(handle.db, { eventId: id, userId: b.id, target: { kind: "role", slotId: tank }, actorUserId: owner });
      expect(result).toMatchObject({ ok: false, reason: "role_full" });
      expect((await signupOf(id, b.id))[0]).toMatchObject({ status: "confirmed", roleName: "Healer" });
    });
  });

  describe("confirmado não vai para a espera com o evento em andamento (item 3)", () => {
    it("recusa mandar confirmado para a espera e não mexe em nada", async () => {
      const { id, healer } = await openEvent(0n, "Sem espera em andamento");
      const a = await user();
      await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: healer });
      await start(id, new Date("2026-05-03T20:00:00.000Z"));
      const result = await moveEventSignup(handle.db, { eventId: id, userId: a.id, target: { kind: "waitlist" }, actorUserId: owner });
      expect(result).toMatchObject({ ok: false, reason: "waitlist_while_running" });
      expect((await signupOf(id, a.id))[0]).toMatchObject({ status: "confirmed" });
    });
  });

  describe("aceite da espera com o evento em andamento (item 2)", () => {
    it("dá vaga livre a quem está na espera, cobra a taxa de novo e grava presence_from = agora", async () => {
      const { id, tank } = await openEvent(10n, "Aceite da espera");
      const first = await user(100n);
      const waiting = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: first.id, slotId: tank });
      const queued = await joinEventRole(handle.db, { eventId: id, userId: waiting.id, slotId: tank });
      if (!queued.ok) throw new Error(queued.reason);
      expect(queued.signup.status).toBe("waitlist");
      expect(await balance(waiting.id)).toBe(90n);
      await start(id, new Date("2026-05-04T20:00:00.000Z"));
      // O início devolveu a taxa de quem esperava (F6-42): saldo volta a 100.
      expect(await balance(waiting.id)).toBe(100n);
      // Libera a Tank tirando o titular, em andamento: a espera NÃO sobe sozinha (item 6).
      const removed = await removeEventSignup(handle.db, { eventId: id, userId: first.id, actorUserId: owner, at: new Date("2026-05-04T20:30:00.000Z") });
      expect(removed.ok).toBe(true);
      expect((await signupOf(id, waiting.id))[0]).toMatchObject({ status: "waitlist" });

      const at = new Date("2026-05-04T20:40:00.000Z");
      const accepted = await moveEventSignup(handle.db, { eventId: id, userId: waiting.id, target: { kind: "role", slotId: tank }, actorUserId: owner, at });
      if (!accepted.ok) throw new Error(accepted.reason);
      expect(accepted.charged).toBe(10n);
      expect(accepted.promoted).toBeNull();
      expect(accepted.previous).toMatchObject({ roleName: "Tank", status: "waitlist" });
      expect(await balance(waiting.id)).toBe(90n);
      // A linha nova aponta para a cobrança NOVA, nunca para a que o início estornou.
      const entries = await feeEntriesOf(waiting.id);
      const freshId = await feeOf(accepted.signup.id);
      const fresh = entries.find((e) => e.id === freshId)!;
      expect(fresh.amount).toBe(-10n);
      expect(fresh.kind).toBe("entry_fee");
      expect(await reversalCountOf(fresh.id)).toBe(0);
      const [row] = await handle.db.select().from(schema.eventSignups).where(eq(schema.eventSignups.id, accepted.signup.id));
      expect(row!.presenceFrom?.toISOString()).toBe(at.toISOString());
    });

    it("saldo insuficiente recusa o aceite inteiro, sem dizer o saldo na resposta", async () => {
      const { id, tank } = await openEvent(10n, "Sem saldo no aceite");
      const first = await user(100n);
      const broke = await user(10n);
      await joinEventRole(handle.db, { eventId: id, userId: first.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: broke.id, slotId: tank });
      await start(id, new Date("2026-05-05T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: first.id, actorUserId: owner, at: new Date("2026-05-05T20:10:00.000Z") });
      // Gastou o saldo depois de entrar na espera: o início devolveu 10, então sobram 20. Gasta tudo.
      await insertLedgerEntry(handle.db, { userId: broke.id, currency: "buffunfa", amount: -20n, kind: "adjustment", memo: "gasto do teste" });
      const before = await balance(broke.id);
      const result = await moveEventSignup(handle.db, { eventId: id, userId: broke.id, target: { kind: "role", slotId: tank }, actorUserId: owner });
      expect(result).toMatchObject({ ok: false, reason: "insufficient_funds", fee: 10n });
      expect(await balance(broke.id)).toBe(before);
      expect((await signupOf(id, broke.id))[0]).toMatchObject({ status: "waitlist" });
    });

    it("role lotada não aceita quem está na espera", async () => {
      const { id, tank } = await openEvent(10n, "Lotada no aceite");
      const first = await user(100n);
      const waiting = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: first.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: waiting.id, slotId: tank });
      await start(id, new Date("2026-05-06T20:00:00.000Z"));
      const result = await moveEventSignup(handle.db, { eventId: id, userId: waiting.id, target: { kind: "role", slotId: tank }, actorUserId: owner });
      expect(result).toMatchObject({ ok: false, reason: "role_full" });
      expect(await balance(waiting.id)).toBe(100n);
    });
  });

  describe("adição pelo painel e reaproveitamento da taxa (item 4)", () => {
    it("quem foi tirado e entra de novo, sem estorno da taxa, não paga em dobro", async () => {
      const { id, healer } = await openEvent(10n, "Readicionar sem dobro");
      const member = await user(100n);
      const joinedMember = await joinEventRole(handle.db, { eventId: id, userId: member.id, slotId: healer });
      if (!joinedMember.ok) throw new Error(joinedMember.reason);
      const originalFee = await feeOf(joinedMember.signup.id);
      await start(id, new Date("2026-05-07T20:00:00.000Z"));
      expect(await balance(member.id)).toBe(90n);
      const removed = await removeEventSignup(handle.db, { eventId: id, userId: member.id, actorUserId: owner, at: new Date("2026-05-07T20:10:00.000Z") });
      expect(removed.ok).toBe(true);
      expect(await balance(member.id)).toBe(90n); // F6-13: tirar não devolve
      const back = await addLateEventSignup(handle.db, { eventId: id, userId: member.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-07T20:20:00.000Z") });
      if (!back.ok) throw new Error(back.reason);
      expect(back.charged).toBeNull();
      expect(await balance(member.id)).toBe(90n);
      expect(await feeOf(back.signup.id)).toBe(originalFee);
    });

    it("quem saiu antes do início (taxa estornada) entra de novo pagando a taxa", async () => {
      const { id, healer } = await openEvent(10n, "Saiu e voltou");
      const member = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: member.id, slotId: healer });
      await leaveEvent(handle.db, { eventId: id, userId: member.id });
      expect(await balance(member.id)).toBe(100n);
      await start(id, new Date("2026-05-08T20:00:00.000Z"));
      const back = await addLateEventSignup(handle.db, { eventId: id, userId: member.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-08T20:10:00.000Z") });
      if (!back.ok) throw new Error(back.reason);
      expect(back.charged).toBe(10n);
      expect(await balance(member.id)).toBe(90n);
    });

    it("cobrança dupla no clique repetido: uma cobrança, a segunda recusa por já estar inscrito", async () => {
      const { id, healer } = await openEvent(10n, "Clique duplo");
      await start(id, new Date("2026-05-09T20:00:00.000Z"));
      const member = await user(100n);
      const [a, b] = await Promise.all([
        addLateEventSignup(handle.db, { eventId: id, userId: member.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-09T20:05:00.000Z") }),
        addLateEventSignup(handle.db, { eventId: id, userId: member.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-09T20:05:00.000Z") }),
      ]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
      expect([a, b].find((r) => !r.ok)).toMatchObject({ reason: "already_signed_up" });
      expect(await balance(member.id)).toBe(90n);
    });

    it("membro que não existe é recusado sem cobrança", async () => {
      const { id, healer } = await openEvent(10n, "Membro inexistente");
      await start(id, new Date("2026-05-10T20:00:00.000Z"));
      const result = await addLateEventSignup(handle.db, {
        eventId: id,
        userId: "00000000-0000-4000-8000-00000000dead",
        slotId: healer,
        actorUserId: owner,
      });
      expect(result).toMatchObject({ ok: false, reason: "unknown_user" });
    });
  });

  describe("tirar inscrito com o evento em andamento (item 5)", () => {
    it("tira confirmado e da espera, sem devolver taxa e sem promover ninguém", async () => {
      const { id, tank } = await openEvent(10n, "Tirar");
      const a = await user(100n);
      const b = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: b.id, slotId: tank });
      await start(id, new Date("2026-05-11T20:00:00.000Z"));
      const beforeA = await balance(a.id);
      const removed = await removeEventSignup(handle.db, { eventId: id, userId: a.id, actorUserId: owner, at: new Date("2026-05-11T20:10:00.000Z") });
      if (!removed.ok) throw new Error(removed.reason);
      expect(removed.signup.status).toBe("cancelled");
      expect(removed.previous).toMatchObject({ roleName: "Tank", status: "confirmed" });
      expect(await balance(a.id)).toBe(beforeA);
      expect((await signupOf(id, b.id))[0]).toMatchObject({ status: "waitlist", position: 1 });
      // Linha não é apagada: continua no histórico como cancelada.
      expect((await signupOf(id, a.id))[0]).toMatchObject({ status: "cancelled" });
    });

    it("tirar quem está na espera renumera a fila", async () => {
      const { id, tank } = await openEvent(0n, "Tirar espera");
      const [c, d, e] = [await user(), await user(), await user()];
      await joinEventRole(handle.db, { eventId: id, userId: c.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: d.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: e.id, slotId: tank });
      await start(id, new Date("2026-05-12T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: d.id, actorUserId: owner, at: new Date("2026-05-12T20:10:00.000Z") });
      expect((await signupOf(id, e.id))[0]).toMatchObject({ status: "waitlist", position: 1 });
    });

    it("antes do início recusa, e quem não está inscrito também", async () => {
      const { id, tank } = await openEvent(0n, "Tirar antes");
      const a = await user();
      await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: tank });
      const early = await removeEventSignup(handle.db, { eventId: id, userId: a.id, actorUserId: owner });
      expect(early).toMatchObject({ ok: false, reason: "not_running", status: "open" });
      await start(id, new Date("2026-05-12T21:00:00.000Z"));
      const stranger = await user();
      expect(await removeEventSignup(handle.db, { eventId: id, userId: stranger.id, actorUserId: owner })).toMatchObject({ ok: false, reason: "not_signed_up" });
    });
  });

  describe("vaga liberada no meio da call não promove sozinha (item 6)", () => {
    it("confirmado que troca de role deixa a vaga antiga livre sem promover a espera", async () => {
      const { id, tank, healer } = await openEvent(0n, "Troca não promove");
      const a = await user();
      const b = await user();
      await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: b.id, slotId: tank });
      await start(id, new Date("2026-05-13T20:00:00.000Z"));
      const moved = await moveEventSignup(handle.db, { eventId: id, userId: a.id, target: { kind: "role", slotId: healer }, actorUserId: owner });
      if (!moved.ok) throw new Error(moved.reason);
      expect(moved.promoted).toBeNull();
      expect((await signupOf(id, b.id))[0]).toMatchObject({ status: "waitlist" });
    });
  });

  describe("disputa pela última vaga (AC#1, trava do evento)", () => {
    it("oito aceites simultâneos para a última vaga: exatamente um entra e só um é cobrado", async () => {
      const { id, tank } = await openEvent(10n, "Última vaga");
      await start(id, new Date("2026-05-14T20:00:00.000Z"));
      const members = await Promise.all(Array.from({ length: 8 }, () => user(100n)));
      const results = await Promise.all(
        members.map((m) => addLateEventSignup(handle.db, { eventId: id, userId: m.id, slotId: tank, actorUserId: owner, at: new Date("2026-05-14T20:05:00.000Z") })),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).every((r) => r.reason === "role_full")).toBe(true);
      const balances = await Promise.all(members.map((m) => balance(m.id)));
      expect(balances.filter((b) => b === 90n)).toHaveLength(1);
      expect(balances.filter((b) => b === 100n)).toHaveLength(7);
    });
  });

  describe("estorno no cancelamento (F6-14) depois de tudo isso", () => {
    it("cada taxa volta no máximo uma vez, inclusive a de quem foi tirado (F6-14)", async () => {
      const { id, tank, healer } = await openEvent(10n, "Cancelamento depois de tudo");
      const a = await user(100n); // Healer, confirmado no início; sai e volta com a mesma taxa
      const x = await user(100n); // Healer, confirmado no início; tirado e nunca volta
      const t = await user(100n); // Tank, titular no início; tirado no meio
      const w = await user(100n); // Tank, espera no início (taxa estornada pelo início); aceito no meio
      const r = await user(100n); // entra no meio pelo painel
      await joinEventRole(handle.db, { eventId: id, userId: a.id, slotId: healer });
      await joinEventRole(handle.db, { eventId: id, userId: x.id, slotId: healer });
      await joinEventRole(handle.db, { eventId: id, userId: t.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: w.id, slotId: tank });
      await start(id, new Date("2026-05-15T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: x.id, actorUserId: owner, at: new Date("2026-05-15T20:10:00.000Z") });
      const entered = await addLateEventSignup(handle.db, { eventId: id, userId: r.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-15T20:12:00.000Z") });
      if (!entered.ok) throw new Error(entered.reason);
      await removeEventSignup(handle.db, { eventId: id, userId: a.id, actorUserId: owner, at: new Date("2026-05-15T20:13:00.000Z") });
      const back = await addLateEventSignup(handle.db, { eventId: id, userId: a.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-15T20:14:00.000Z") });
      if (!back.ok) throw new Error(back.reason);
      expect(back.charged).toBeNull();
      await removeEventSignup(handle.db, { eventId: id, userId: t.id, actorUserId: owner, at: new Date("2026-05-15T20:15:00.000Z") });
      const accepted = await moveEventSignup(handle.db, { eventId: id, userId: w.id, target: { kind: "role", slotId: tank }, actorUserId: owner, at: new Date("2026-05-15T20:16:00.000Z") });
      if (!accepted.ok) throw new Error(accepted.reason);
      expect(accepted.charged).toBe(10n);

      // Antes do cancelamento: quem foi tirado segue com a taxa paga (F6-13), e w pagou de novo.
      expect(await balance(x.id)).toBe(90n);
      expect(await balance(t.id)).toBe(90n);
      expect(await balance(a.id)).toBe(90n);
      expect(await balance(w.id)).toBe(90n);

      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "teste" });
      if (!cancelled.ok) throw new Error("não cancelou");
      // F6-14: evento cancelado devolve a todos, inclusive quem foi tirado no meio (cada um uma vez).
      expect(cancelled.refunds.map((x2) => x2.userId).sort()).toEqual([a.id, r.id, t.id, w.id, x.id].sort());
      for (const member of [a, r, t, w, x]) expect(await balance(member.id)).toBe(100n);
      // Nenhuma taxa foi estornada duas vezes: cada cobrança tem no máximo um estorno.
      for (const member of [a, x, t, w, r]) {
        for (const entry of await feeEntriesOf(member.id)) {
          if (entry.kind === "entry_fee") expect(await reversalCountOf(entry.id)).toBeLessThanOrEqual(1);
        }
      }
    });
  });

  describe("cancelamento devolve a quem saiu no meio, uma vez (F6-14)", () => {
    it("quem foi tirado com o evento em andamento recebe a taxa de volta quando o evento é cancelado", async () => {
      const { id, healer } = await openEvent(10n, "Tirado e cancelado");
      const m = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: m.id, slotId: healer });
      await start(id, new Date("2026-05-20T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: m.id, actorUserId: owner, at: new Date("2026-05-20T20:10:00.000Z") });
      expect(await balance(m.id)).toBe(90n);
      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "teste" });
      if (!cancelled.ok) throw new Error("não cancelou");
      expect(await balance(m.id)).toBe(100n);
      expect(cancelled.refunds).toEqual([{ userId: m.id, amount: 10n }]);
    });

    it("tirado, readicionado e cancelado: a taxa volta uma vez só, mesmo com duas linhas apontando para ela", async () => {
      const { id, healer } = await openEvent(10n, "Tirado, readicionado e cancelado");
      const m = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: m.id, slotId: healer });
      await start(id, new Date("2026-05-21T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: m.id, actorUserId: owner, at: new Date("2026-05-21T20:10:00.000Z") });
      const back = await addLateEventSignup(handle.db, { eventId: id, userId: m.id, slotId: healer, actorUserId: owner, at: new Date("2026-05-21T20:20:00.000Z") });
      if (!back.ok) throw new Error(back.reason);
      expect(back.charged).toBeNull();
      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "teste" });
      if (!cancelled.ok) throw new Error("não cancelou");
      expect(await balance(m.id)).toBe(100n);
      expect(cancelled.refunds).toEqual([{ userId: m.id, amount: 10n }]);
      const fees = (await feeEntriesOf(m.id)).filter((e) => e.kind === "entry_fee");
      expect(fees).toHaveLength(1);
      expect(await reversalCountOf(fees[0]!.id)).toBe(1);
    });

    it("quem saiu antes do início (taxa já estornada) não recebe de novo no cancelamento", async () => {
      const { id, healer } = await openEvent(10n, "Saiu antes e cancelado");
      const m = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: m.id, slotId: healer });
      await leaveEvent(handle.db, { eventId: id, userId: m.id });
      expect(await balance(m.id)).toBe(100n);
      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "teste" });
      if (!cancelled.ok) throw new Error("não cancelou");
      expect(cancelled.refunds).toEqual([]);
      expect(await balance(m.id)).toBe(100n);
      const [fee] = (await feeEntriesOf(m.id)).filter((e) => e.kind === "entry_fee");
      expect(await reversalCountOf(fee!.id)).toBe(1);
    });

    it("trocou de role duas vezes: as três linhas copiam a mesma taxa e ela volta uma vez", async () => {
      const { id, tank, healer } = await openEvent(10n, "Trocou duas vezes");
      const m = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: m.id, slotId: healer });
      await moveEventSignup(handle.db, { eventId: id, userId: m.id, target: { kind: "role", slotId: tank }, actorUserId: owner });
      await moveEventSignup(handle.db, { eventId: id, userId: m.id, target: { kind: "role", slotId: healer }, actorUserId: owner });
      expect(await balance(m.id)).toBe(90n);
      const cancelled = await applyEventTransition(handle.db, id, "cancelled", { reason: "teste" });
      if (!cancelled.ok) throw new Error("não cancelou");
      expect(cancelled.refunds).toEqual([{ userId: m.id, amount: 10n }]);
      expect(await balance(m.id)).toBe(100n);
      const [fee] = (await feeEntriesOf(m.id)).filter((e) => e.kind === "entry_fee");
      expect(await reversalCountOf(fee!.id)).toBe(1);
    });
  });

  describe("espera que aceitaria cobrando (chargeOnAccept)", () => {
    it("só marca a espera de evento em andamento com taxa e sem estorno pendente", async () => {
      const { id, tank } = await openEvent(10n, "Marca cobrança");
      const first = await user(100n);
      const waiting = await user(100n);
      await joinEventRole(handle.db, { eventId: id, userId: first.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: waiting.id, slotId: tank });
      const beforeStart = await listWaitlistAcceptCharges(handle.db, id);
      expect(beforeStart).toEqual([]);
      await start(id, new Date("2026-05-16T20:00:00.000Z"));
      const waitingRow = (await signupOf(id, waiting.id))[0]!;
      expect(await listWaitlistAcceptCharges(handle.db, id)).toEqual([waitingRow.id]);
      const free = await user();
      const { id: other } = await openEvent(0n, "Sem taxa");
      await joinEventRole(handle.db, { eventId: other, userId: free.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: other, userId: waiting.id, slotId: tank });
      await start(other, new Date("2026-05-16T20:00:00.000Z"));
      expect(await listWaitlistAcceptCharges(handle.db, other)).toEqual([]);
    });
  });

  describe("busca de quem adicionar com o evento em andamento (TASK-093, candidatos)", () => {
    /** Membro com nome do Discord controlado, para a busca achar pelo que o teste escolheu. */
    const named = async (name: string, buffunfa = 0n, nick: string | null = null) => {
      const member = await user(buffunfa);
      await handle.db.update(schema.users).set({ discordUsername: name, gameNick: nick }).where(eq(schema.users.id, member.id));
      return member;
    };

    it("exclui banidos e quem tem inscrição ativa neste evento; quem foi tirado volta a aparecer", async () => {
      const { id, tank, healer } = await openEvent(10n, "Candidatos exclusões");
      const ativo = await named("exc93ativo", 100n);
      const espera = await named("exc93espera", 100n);
      const banido = await named("exc93banido", 100n);
      const tirado = await named("exc93tirado", 100n);
      await joinEventRole(handle.db, { eventId: id, userId: ativo.id, slotId: healer });
      await joinEventRole(handle.db, { eventId: id, userId: tirado.id, slotId: healer });
      await joinEventRole(handle.db, { eventId: id, userId: espera.id, slotId: tank });
      await joinEventRole(handle.db, { eventId: id, userId: (await user()).id, slotId: tank });
      await banUser(handle.db, { userId: banido.id, actorId: owner, reason: "teste" });
      await start(id, new Date("2026-05-30T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: tirado.id, actorUserId: owner, at: new Date("2026-05-30T20:10:00.000Z") });
      const found = (await listAddCandidates(handle.db, { eventId: id, search: "exc93" })).map((c) => c.userId);
      expect(found).toContain(tirado.id);
      expect(found).not.toContain(ativo.id);
      expect(found).not.toContain(espera.id);
      expect(found).not.toContain(banido.id);
    });

    it("casa o termo no nick aprovado e no nome do Discord, e trata % e _ como texto", async () => {
      const { id } = await openEvent(0n, "Candidatos curinga");
      const porNick = await named("zz93outro", 0n, "Nickcand93");
      const porNome = await named("cand93nome");
      const literal = await named("cand93%wild");
      const parecido = await named("cand93xwild");
      const porNickAchado = (await listAddCandidates(handle.db, { eventId: id, search: "nickcand93" })).map((c) => c.userId);
      expect(porNickAchado).toEqual([porNick.id]);
      expect((await listAddCandidates(handle.db, { eventId: id, search: "cand93nome" })).map((c) => c.userId)).toEqual([porNome.id]);
      const pct = (await listAddCandidates(handle.db, { eventId: id, search: "%w" })).map((c) => c.userId);
      expect(pct).toEqual([literal.id]);
      expect(pct).not.toContain(parecido.id);
      expect(await listAddCandidates(handle.db, { eventId: id, search: "%%" })).toEqual([]);
    });

    it("devolve no máximo 10, ordenados pelo nome que aparece", async () => {
      const { id } = await openEvent(0n, "Candidatos limite");
      const criados = [];
      for (let i = 12; i >= 1; i--) criados.push(await named(`cand93lote${String(i).padStart(2, "0")}`));
      const achados = await listAddCandidates(handle.db, { eventId: id, search: "cand93lote" });
      expect(achados).toHaveLength(10);
      const nomes = achados.map((c) => c.name);
      expect(nomes).toEqual([...nomes].sort());
      expect(nomes[0]).toBe("cand93lote01");
    });

    it("chargeOnAdd segue a regra do aceite: paga de novo só quando a taxa anterior foi estornada", async () => {
      const { id, healer } = await openEvent(10n, "Candidatos cobrança");
      const novo = await named("chg93novo", 100n);
      const tirado = await named("chg93tiradopago", 100n);
      const saiu = await named("chg93saiu", 100n);
      await joinEventRole(handle.db, { eventId: id, userId: tirado.id, slotId: healer });
      await joinEventRole(handle.db, { eventId: id, userId: saiu.id, slotId: healer });
      await leaveEvent(handle.db, { eventId: id, userId: saiu.id });
      await start(id, new Date("2026-05-31T20:00:00.000Z"));
      await removeEventSignup(handle.db, { eventId: id, userId: tirado.id, actorUserId: owner, at: new Date("2026-05-31T20:10:00.000Z") });
      const porId = Object.fromEntries((await listAddCandidates(handle.db, { eventId: id, search: "chg93" })).map((c) => [c.userId, c.chargeOnAdd]));
      expect(porId[novo.id]).toBe(true);
      expect(porId[tirado.id]).toBe(false);
      expect(porId[saiu.id]).toBe(true);
    });

    it("evento sem taxa nunca cobra", async () => {
      const { id } = await openEvent(0n, "Candidatos grátis");
      const membro = await named("cand93gratis", 0n);
      await start(id, new Date("2026-05-31T21:00:00.000Z"));
      expect(await listAddCandidates(handle.db, { eventId: id, search: "cand93gratis" })).toEqual([{ userId: membro.id, name: "cand93gratis", chargeOnAdd: false }]);
    });
  });

  describe("caller só adiciona quem está na call agora (TASK-093, regra da call)", () => {
    const CH = "call-93-regra";
    const enter = (discordId: string, at: Date, channel = CH) => openVoiceSession(handle.db, { discordUserId: discordId, channelId: channel, at });
    const leave = (discordId: string, at: Date) => closeVoiceSession(handle.db, discordId, at);

    it("quem está na call entra e a taxa é cobrada uma vez", async () => {
      const { id, healer } = await openEvent(10n, "Regra da call, dentro");
      await start(id, new Date("2026-06-01T20:00:00.000Z"));
      const dentro = await user(100n);
      await enter(dentro.discordId, new Date("2026-06-01T20:01:00.000Z"));
      const res = await addLateEventSignup(handle.db, { eventId: id, userId: dentro.id, slotId: healer, actorUserId: owner, at: new Date("2026-06-01T20:02:00.000Z"), requiredCallChannelId: CH });
      if (!res.ok) throw new Error(res.reason);
      expect(res.charged).toBe(10n);
      expect(await balance(dentro.id)).toBe(90n);
    });

    it("fora da call: recusa sem cobrar e sem criar inscrição", async () => {
      const { id, healer } = await openEvent(10n, "Regra da call, fora");
      await start(id, new Date("2026-06-02T20:00:00.000Z"));
      const fora = await user(100n);
      const res = await addLateEventSignup(handle.db, { eventId: id, userId: fora.id, slotId: healer, actorUserId: owner, requiredCallChannelId: CH });
      expect(res).toMatchObject({ ok: false, reason: "not_in_call" });
      expect(await balance(fora.id)).toBe(100n);
      expect(await signupOf(id, fora.id)).toEqual([]);
    });

    it("saiu da call entre buscar e adicionar: recusa do mesmo jeito", async () => {
      const { id, healer } = await openEvent(10n, "Regra da call, saiu");
      await start(id, new Date("2026-06-03T20:00:00.000Z"));
      const quase = await user(100n);
      await enter(quase.discordId, new Date("2026-06-03T20:01:00.000Z"));
      await leave(quase.discordId, new Date("2026-06-03T20:05:00.000Z"));
      const res = await addLateEventSignup(handle.db, { eventId: id, userId: quase.id, slotId: healer, actorUserId: owner, requiredCallChannelId: CH });
      expect(res).toMatchObject({ ok: false, reason: "not_in_call" });
      expect(await balance(quase.id)).toBe(100n);
    });

    it("sessão aberta em outro canal não conta; evento sem canal ninguém está na call", async () => {
      const { id, healer } = await openEvent(10n, "Regra da call, outro canal");
      await start(id, new Date("2026-06-04T20:00:00.000Z"));
      const outro = await user(100n);
      await enter(outro.discordId, new Date("2026-06-04T20:01:00.000Z"), "outro-canal-93");
      expect(await addLateEventSignup(handle.db, { eventId: id, userId: outro.id, slotId: healer, actorUserId: owner, requiredCallChannelId: CH })).toMatchObject({ reason: "not_in_call" });
      expect(await addLateEventSignup(handle.db, { eventId: id, userId: outro.id, slotId: healer, actorUserId: owner, requiredCallChannelId: null })).toMatchObject({ reason: "not_in_call" });
    });

    it("sem restrição (staff) adiciona quem está fora da call", async () => {
      const { id, healer } = await openEvent(0n, "Regra da call, staff");
      await start(id, new Date("2026-06-05T20:00:00.000Z"));
      const fora = await user();
      const res = await addLateEventSignup(handle.db, { eventId: id, userId: fora.id, slotId: healer, actorUserId: owner });
      expect(res.ok).toBe(true);
    });

    it("candidatos do caller: só quem está na call; sem restrição, todos; evento sem canal, vazio", async () => {
      const { id } = await openEvent(0n, "Regra da call, candidatos");
      await start(id, new Date("2026-06-06T20:00:00.000Z"));
      const dentro = await user();
      const fora = await user();
      await handle.db.update(schema.users).set({ discordUsername: "cand93call_dentro", gameNick: null }).where(eq(schema.users.id, dentro.id));
      await handle.db.update(schema.users).set({ discordUsername: "cand93call_fora", gameNick: null }).where(eq(schema.users.id, fora.id));
      await enter(dentro.discordId, new Date("2026-06-06T20:01:00.000Z"));
      const porCanal = (await listAddCandidates(handle.db, { eventId: id, search: "cand93call", callChannelId: CH })).map((c) => c.userId);
      expect(porCanal).toEqual([dentro.id]);
      const todos = (await listAddCandidates(handle.db, { eventId: id, search: "cand93call" })).map((c) => c.userId).sort();
      expect(todos).toEqual([dentro.id, fora.id].sort());
      expect(await listAddCandidates(handle.db, { eventId: id, search: "cand93call", callChannelId: null })).toEqual([]);
    });
  });
});
