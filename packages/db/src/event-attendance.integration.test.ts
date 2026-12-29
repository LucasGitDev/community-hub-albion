import { BUFFUNFA_ROLE_MAX, type EventDto } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyEventTransition,
  createDb,
  createEvent,
  createLootSplit,
  getEvent,
  getLedgerBalance,
  joinEventRole,
  listEventRoleBuffunfa,
  listEventPresence,
  listEventRoles,
  listLedgerEntriesByReference,
  openVoiceSession,
  payEventAttendance,
  previewEventAttendance,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventPresence,
  setEventRoleBuffunfa,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de Buffunfa por presença não podem ser pulados");

const HOUR = 3_600_000;

/**
 * Buffunfa por participação em evento (TASK-057, F6-8 a F6-11; revisada na TASK-072) contra
 * Postgres real: a faixa que o template **sugere**, o valor que o caller move em lote ou por role
 * até o teto do sistema, o corte binário dos 90% e o pagamento que só acontece uma vez.
 */
describe.skipIf(!baseUrl)("Buffunfa por presença em evento (TASK-057, Postgres real)", () => {
  let handle: DbHandle;
  let templateId: string;
  let seq = 0;

  const nextUser = async (): Promise<{ id: string; discordId: string }> => {
    const discordId = `7400000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `buf${seq}` });
    return { id: user.id, discordId };
  };

  /** Inscreve na role pedida (as duas vagas do template têm nome de role diferente). */
  const signUp = async (eventId: string, userId: string, roleName: string) => {
    const slots = await handle.db.select().from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.eventId, eventId));
    const slot = slots.find((s) => s.name === roleName)!;
    const joined = await joinEventRole(handle.db, { eventId, userId, slotId: slot.id });
    if (!joined.ok) throw new Error(joined.reason);
  };

  const slotIdOf = async (eventId: string, roleName: string): Promise<string> => {
    const slots = await listEventRoleBuffunfa(handle.db, eventId);
    return slots.find((s) => s.name === roleName)!.slotId;
  };

  /**
   * Evento finalizado com janela de uma hora. `channelId` null = evento sem canal carimbado, que é o
   * caso da F6-11 (o bot nunca gravou o canal, então não houve medição).
   */
  const FIXED_START = new Date("2026-03-01T20:00:00.000Z");

  /** Evento criado, aberto, com as inscrições e **em andamento**: a presença ainda não fechou. */
  const runningEvent = async (owner: string, channelId: string | null, signUps: { userId: string; roleName: string }[] = []): Promise<{ id: string; startedAt: Date }> => {
    const created = await createEvent(handle.db, {
      templateId,
      name: `Evento ${++seq}`,
      description: null,
      startsAt: null,
      signupsCloseAt: null,
      ownerUserId: owner,
      createdBy: owner,
    });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    if (!(await applyEventTransition(handle.db, id, "open")).ok) throw new Error("não abriu");
    for (const s of signUps) await signUp(id, s.userId, s.roleName);
    if (!(await applyEventTransition(handle.db, id, "running")).ok) throw new Error("não iniciou");
    if (channelId) await setEventVoiceChannelId(handle.db, id, channelId);
    await handle.db.update(schema.events).set({ startedAt: FIXED_START }).where(eq(schema.events.id, id));
    return { id, startedAt: FIXED_START };
  };

  /** Evento finalizado com janela de uma hora. Ver `runningEvent` para o `channelId` nulo. */
  const finishedEvent = async (owner: string, channelId: string | null, signUps: { userId: string; roleName: string }[] = []): Promise<{ event: EventDto; startedAt: Date; finishedAt: Date }> => {
    const { id, startedAt } = await runningEvent(owner, channelId, signUps);
    const finishedAt = new Date(startedAt.getTime() + HOUR);
    if (!(await applyEventTransition(handle.db, id, "finished", { at: finishedAt })).ok) throw new Error("não finalizou");
    return { event: (await getEvent(handle.db, id))!, startedAt, finishedAt };
  };

  /** Recibo de uma linha por usuário, para comparar sem depender da ordem da lista. */
  const byUser = (rows: { userId: string | null; amount: bigint; skip: string | null; presenceEditedAfterPayment: boolean }[]) =>
    Object.fromEntries(rows.map((r) => [r.userId!, { amount: r.amount, skip: r.skip, edited: r.presenceEditedAfterPayment }]));

  const voice = async (discordUserId: string, channelId: string, from: Date, to: Date) => {
    const session = await openVoiceSession(handle.db, { discordUserId, channelId, at: from });
    await handle.db.update(schema.voiceSessions).set({ endedAt: to }).where(eq(schema.voiceSessions.id, session.id));
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_attendance`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    const roles = await listEventRoles(handle.db);
    const template = await saveEventTemplate(handle.db, {
      name: "Template da Buffunfa",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 5, buffunfaMin: 10n, buffunfaMax: 40n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 5, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!template.ok) throw new Error(template.reason);
    templateId = template.template.id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  it("a faixa do template vira snapshot na vaga e o valor nasce no mínimo (AC#4)", async () => {
    const owner = await nextUser();
    const { event } = await finishedEvent(owner.id, "chan-faixa");
    const tank = event.roles.find((r) => r.name === "Tank")!;
    expect([tank.buffunfaMin, tank.buffunfaMax, tank.buffunfaValue]).toEqual(["10", "40", "10"]);
    const healer = event.roles.find((r) => r.name === "Healer")!;
    expect([healer.buffunfaMin, healer.buffunfaMax, healer.buffunfaValue]).toEqual(["0", "0", "0"]);
  });

  it("o valor da role aceita qualquer inteiro até o teto do sistema, inclusive acima da faixa do template (AC#2, AC#3)", async () => {
    const owner = await nextUser();
    const { event } = await finishedEvent(owner.id, "chan-ajuste");
    const slotId = await slotIdOf(event.id, "Tank");
    const valueOf = async (name: string) => (await getEvent(handle.db, event.id))!.roles.find((r) => r.name === name)!.buffunfaValue;

    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 40n)).toMatchObject({ ok: true, roles: 1 });
    expect(await valueOf("Tank")).toBe("40");
    // Acima do máximo da faixa do template (40) e abaixo do mínimo (10): os dois passam agora.
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 900n)).toMatchObject({ ok: true, roles: 1 });
    expect(await valueOf("Tank")).toBe("900");
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 3n)).toMatchObject({ ok: true, roles: 1 });
    expect(await valueOf("Tank")).toBe("3");
    // O teto do sistema continua recusando, e a recusa não deixa rastro.
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, BUFFUNFA_ROLE_MAX)).toMatchObject({ ok: true, roles: 1 });
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, BUFFUNFA_ROLE_MAX + 1n)).toEqual({ ok: false, reason: "above_max" });
    expect(await valueOf("Tank")).toBe(BUFFUNFA_ROLE_MAX.toString());
    expect(await setEventRoleBuffunfa(handle.db, event.id, crypto.randomUUID(), 5n)).toEqual({ ok: false, reason: "not_found" });
  });

  it("o lote põe todas as roles no mesmo valor e o ajuste individual vale por cima dele (AC#1, AC#2)", async () => {
    const owner = await nextUser();
    const { event } = await finishedEvent(owner.id, "chan-lote");
    const valuesOf = async () => Object.fromEntries((await getEvent(handle.db, event.id))!.roles.map((r) => [r.name, r.buffunfaValue]));
    // Ponto de partida: as duas roles saem do template com valores **diferentes** (10 e 0).
    expect(await valuesOf()).toEqual({ Tank: "10", Healer: "0" });

    expect(await setEventRoleBuffunfa(handle.db, event.id, null, 77n)).toMatchObject({ ok: true, roles: 2 });
    expect(await valuesOf()).toEqual({ Tank: "77", Healer: "77" });

    // Depois do lote, o tank continua editável sozinho — é o gesto de preencher vaga escassa.
    expect(await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 120n)).toMatchObject({ ok: true, roles: 1 });
    expect(await valuesOf()).toEqual({ Tank: "120", Healer: "77" });

    // E um lote novo por cima reescreve tudo de novo, inclusive o ajuste individual.
    expect(await setEventRoleBuffunfa(handle.db, event.id, null, 5n)).toMatchObject({ ok: true, roles: 2 });
    expect(await valuesOf()).toEqual({ Tank: "5", Healer: "5" });

    // O teto do sistema também vale no lote, e recusar não move role nenhuma.
    expect(await setEventRoleBuffunfa(handle.db, event.id, null, BUFFUNFA_ROLE_MAX + 1n)).toEqual({ ok: false, reason: "above_max" });
    expect(await valuesOf()).toEqual({ Tank: "5", Healer: "5" });
  });

  it("evento de template antigo, com faixa 0 a 0, paga Buffunfa de verdade (AC#6)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    // Healer no template da suíte é exatamente o caso da F6-51: faixa 0 a 0, que antes travava tudo.
    const { event, startedAt } = await finishedEvent(owner.id, "chan-zerado", [{ userId: membro.id, roleName: "Healer" }]);
    const healer = event.roles.find((r) => r.name === "Healer")!;
    expect([healer.buffunfaMin, healer.buffunfaMax, healer.buffunfaValue]).toEqual(["0", "0", "0"]);
    await voice(membro.discordId, "chan-zerado", startedAt, new Date(startedAt.getTime() + HOUR));

    expect(await setEventRoleBuffunfa(handle.db, event.id, null, 60n)).toMatchObject({ ok: true, roles: 2 });
    const preview = (await previewEventAttendance(handle.db, event.id))!;
    expect(preview.rows.find((r) => r.userId === membro.id)!.skip).toBeNull();
    expect(preview.total).toBe(60n);

    expect(await payEventAttendance(handle.db, event.id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(60n);
  });

  it("a janela começa na primeira entrada no canal, não no início do evento (TASK-073)", async () => {
    const owner = await nextUser();
    const dono = await nextUser();
    const atrasado = await nextUser();
    const { event, startedAt, finishedAt } = await finishedEvent(owner.id, "chan-janela", [
      { userId: dono.id, roleName: "Tank" },
      { userId: atrasado.id, roleName: "Tank" },
    ]);

    // O relato que originou a correção: call de menos de um minuto, e a pessoa ficou com 72,66% de
    // presença mesmo tendo ficado do começo ao fim. Entre o evento começar e alguém entrar, o bot
    // ainda cria o canal e arrasta gente da sala de espera — numa call curta esse intervalo é a maior
    // parte da janela, e derrubava justamente quem estava lá o tempo todo.
    const fimCurto = new Date(startedAt.getTime() + 50_000);
    await handle.db.update(schema.events).set({ finishedAt: fimCurto }).where(eq(schema.events.id, event.id));
    const abriuAcall = new Date(startedAt.getTime() + 16_000);
    await voice(dono.discordId, "chan-janela", abriuAcall, fimCurto);
    // Quem entrou na metade da call continua abaixo do corte: o denominador mudou, a regra não.
    await voice(atrasado.discordId, "chan-janela", new Date(abriuAcall.getTime() + 17_000), fimCurto);

    const slotId = await slotIdOf(event.id, "Tank");
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 12n)).toMatchObject({ ok: true });

    const preview = (await previewEventAttendance(handle.db, event.id))!;
    expect(preview.windowMs).toBe(fimCurto.getTime() - abriuAcall.getTime());
    expect(preview.rows.find((r) => r.userId === dono.id)).toMatchObject({ skip: null, amount: 12n });
    expect(preview.rows.find((r) => r.userId === atrasado.id)!.skip).toBe("below_presence");

    expect(await payEventAttendance(handle.db, event.id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await getLedgerBalance(handle.db, dono.id, "buffunfa")).toBe(12n);
    expect(await getLedgerBalance(handle.db, atrasado.id, "buffunfa")).toBe(0n);
    void finishedAt;
  });

  it("paga cheio quem bateu 90% e nada a quem ficou abaixo, com o valor do fechamento (AC#3, AC#4, AC#6)", async () => {
    const owner = await nextUser();
    const cheio = await nextUser();
    const quase = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-corte", [
      { userId: cheio.id, roleName: "Tank" },
      { userId: quase.id, roleName: "Tank" },
    ]);
    await voice(cheio.discordId, "chan-corte", startedAt, new Date(startedAt.getTime() + HOUR));
    // 89% da janela: um pouco abaixo do corte, e o corte é binário (F6-10).
    await voice(quase.discordId, "chan-corte", startedAt, new Date(startedAt.getTime() + HOUR * 0.89));

    // O valor sobe **depois** das inscrições: quem entrou antes recebe o valor do fechamento (F6-9).
    const slotId = await slotIdOf(event.id, "Tank");
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 35n)).toMatchObject({ ok: true, roles: 1 });

    const preview = (await previewEventAttendance(handle.db, event.id))!;
    expect(preview.measured).toBe(true);
    expect(preview.total).toBe(35n);
    expect(preview.rows.find((r) => r.userId === quase.id)!.skip).toBe("below_presence");

    const paid = await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(paid).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await getLedgerBalance(handle.db, cheio.id, "buffunfa")).toBe(35n);
    expect(await getLedgerBalance(handle.db, quase.id, "buffunfa")).toBe(0n);
    // Buffunfa não é prata: o saldo de prata não se move (F6-1).
    expect(await getLedgerBalance(handle.db, cheio.id, "silver")).toBe(0n);

    const entries = await listLedgerEntriesByReference(handle.db, "event", event.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ userId: cheio.id, amount: 35n, currency: "buffunfa", kind: "event_attendance" });
    expect(entries[0]!.memo).toContain("(Tank)");
  });

  it("todos da mesma role recebem o mesmo valor, seja qual for o instante da inscrição (AC#3)", async () => {
    const owner = await nextUser();
    const cedo = await nextUser();
    const tarde = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-igual", [
      { userId: cedo.id, roleName: "Tank" },
      { userId: tarde.id, roleName: "Tank" },
    ]);
    await voice(cedo.discordId, "chan-igual", startedAt, new Date(startedAt.getTime() + HOUR));
    await voice(tarde.discordId, "chan-igual", startedAt, new Date(startedAt.getTime() + HOUR * 0.92));
    await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 22n);
    await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(await getLedgerBalance(handle.db, cedo.id, "buffunfa")).toBe(22n);
    expect(await getLedgerBalance(handle.db, tarde.id, "buffunfa")).toBe(22n);
  });

  it("evento sem canal de presença não paga a ninguém (AC#5)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { event } = await finishedEvent(owner.id, null, [{ userId: membro.id, roleName: "Tank" }]);
    expect(event.presenceChannelId).toBeNull();
    const preview = (await previewEventAttendance(handle.db, event.id))!;
    expect(preview.measured).toBe(false);
    expect(preview.total).toBe(0n);
    expect(preview.rows.every((r) => r.skip === "no_channel")).toBe(true);

    const paid = await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(paid).toEqual({ ok: false, reason: "not_measured" });
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(0n);
    // Nem carimbo: recusar sem carimbar é o que deixa o caller voltar depois de arrumar o evento.
    expect((await getEvent(handle.db, event.id))!.buffunfaPaidAt).toBeNull();
  });

  it("paga uma vez só e congela o valor por role depois do fechamento (AC#6)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-idem", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-idem", startedAt, new Date(startedAt.getTime() + HOUR));
    const slotId = await slotIdOf(event.id, "Tank");
    await setEventRoleBuffunfa(handle.db, event.id, slotId, 30n);

    const first = await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(first).toMatchObject({ ok: true, alreadyPaid: false });
    const second = await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(second).toMatchObject({ ok: true, alreadyPaid: true });
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(30n);
    expect(await listLedgerEntriesByReference(handle.db, "event", event.id)).toHaveLength(1);

    // Depois de pago tudo congela, com motivo — no individual e no lote (AC#5).
    expect(await setEventRoleBuffunfa(handle.db, event.id, slotId, 10n)).toEqual({ ok: false, reason: "already_paid" });
    expect(await setEventRoleBuffunfa(handle.db, event.id, null, 10n)).toEqual({ ok: false, reason: "already_paid" });
    expect((await getEvent(handle.db, event.id))!.roles.find((r) => r.name === "Tank")!.buffunfaValue).toBe("30");
    expect((await getEvent(handle.db, event.id))!.buffunfaPaidAt).not.toBeNull();
  });

  it("dois pagamentos simultâneos criam Buffunfa uma vez só", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-corrida", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-corrida", startedAt, new Date(startedAt.getTime() + HOUR));
    await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 12n);
    const [a, b] = await Promise.all([payEventAttendance(handle.db, event.id), payEventAttendance(handle.db, event.id)]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(12n);
  });

  it("role sem valor e presente sem inscrição ficam de fora, cada um com seu motivo (AC#4)", async () => {
    const owner = await nextUser();
    const healer = await nextUser();
    const penetra = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-fora", [{ userId: healer.id, roleName: "Healer" }]);
    await voice(healer.discordId, "chan-fora", startedAt, new Date(startedAt.getTime() + HOUR));
    await voice(penetra.discordId, "chan-fora", startedAt, new Date(startedAt.getTime() + HOUR));
    const preview = (await previewEventAttendance(handle.db, event.id))!;
    expect(preview.rows.find((r) => r.userId === healer.id)!.skip).toBe("zero_value");
    expect(preview.rows.find((r) => r.userId === penetra.id)!.skip).toBe("not_signed_up");
    const paid = await payEventAttendance(handle.db, event.id);
    expect(paid).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await listLedgerEntriesByReference(handle.db, "event", event.id)).toHaveLength(0);
    expect(await getLedgerBalance(handle.db, healer.id, "buffunfa")).toBe(0n);
  });

  it("pagar com o evento em andamento recusa, sem lançamento e sem carimbo; finalizado, paga (fix)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { id, startedAt } = await runningEvent(owner.id, "chan-andamento", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-andamento", startedAt, new Date(startedAt.getTime() + HOUR));
    await setEventRoleBuffunfa(handle.db, id, await slotIdOf(id, "Tank"), 20n);

    expect(await payEventAttendance(handle.db, id, { actorUserId: owner.id })).toEqual({ ok: false, reason: "not_finished" });
    expect(await listLedgerEntriesByReference(handle.db, "event", id)).toHaveLength(0);
    expect((await getEvent(handle.db, id))!.buffunfaPaidAt).toBeNull();

    expect((await applyEventTransition(handle.db, id, "finished", { at: new Date(startedAt.getTime() + HOUR) })).ok).toBe(true);
    expect(await payEventAttendance(handle.db, id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(20n);
  });

  it("pagar Buffunfa de evento cancelado depois de iniciado recusa, sem lançamento e sem carimbo (fix)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { id, startedAt } = await runningEvent(owner.id, "chan-cancelado", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-cancelado", startedAt, new Date(startedAt.getTime() + HOUR));
    await setEventRoleBuffunfa(handle.db, id, await slotIdOf(id, "Tank"), 20n);
    expect((await applyEventTransition(handle.db, id, "cancelled", { reason: "a call caiu" })).ok).toBe(true);

    expect(await payEventAttendance(handle.db, id, { actorUserId: owner.id })).toEqual({ ok: false, reason: "not_finished" });
    expect(await listLedgerEntriesByReference(handle.db, "event", id)).toHaveLength(0);
    expect((await getEvent(handle.db, id))!.buffunfaPaidAt).toBeNull();
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(0n);
  });

  it("recibo congelado: editar a presença depois de pago não muda quem recebe nem quanto, e o ledger fica igual (fix)", async () => {
    const owner = await nextUser();
    const cheio = await nextUser();
    const falto = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-recibo", [
      { userId: cheio.id, roleName: "Tank" },
      { userId: falto.id, roleName: "Tank" },
    ]);
    await voice(cheio.discordId, "chan-recibo", startedAt, new Date(startedAt.getTime() + HOUR));
    await voice(falto.discordId, "chan-recibo", startedAt, new Date(startedAt.getTime() + HOUR * 0.5));
    await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 25n);
    expect(await payEventAttendance(handle.db, event.id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });

    const antes = byUser((await previewEventAttendance(handle.db, event.id))!.rows);
    expect(antes[cheio.id]).toEqual({ amount: 25n, skip: null, edited: false });
    expect(antes[falto.id]).toEqual({ amount: 0n, skip: "below_presence", edited: false });

    // O caller zera quem recebeu e sobe quem ficou de fora: a presença do evento muda de verdade...
    const edit = await setEventPresence(handle.db, event.id, {
      entries: [
        { discordUserId: cheio.discordId, presenceBp: 0 },
        { discordUserId: falto.discordId, presenceBp: 10_000 },
      ],
      actorUserId: owner.id,
    });
    expect(edit.ok).toBe(true);
    expect((await listEventPresence(handle.db, event.id)).find((c) => c.userId === falto.id)!.presenceBp).toBe(10_000);

    // ...mas o recibo continua com as mesmas pessoas e os mesmos valores, marcando a edição.
    const depois = await previewEventAttendance(handle.db, event.id);
    expect(depois).toMatchObject({ total: 25n, paidAt: expect.any(Date) });
    expect(byUser(depois!.rows)).toEqual({
      [cheio.id]: { amount: 25n, skip: null, edited: true },
      [falto.id]: { amount: 0n, skip: "not_paid", edited: true },
    });
    expect(await getLedgerBalance(handle.db, cheio.id, "buffunfa")).toBe(25n);
    expect(await getLedgerBalance(handle.db, falto.id, "buffunfa")).toBe(0n);
    expect(await listLedgerEntriesByReference(handle.db, "event", event.id)).toHaveLength(1);
  });

  it("depois de pago, segunda chamada continua idempotente e devolve o recibo, mesmo com presença editada (fix)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-idem-edit", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-idem-edit", startedAt, new Date(startedAt.getTime() + HOUR));
    await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 14n);
    expect(await payEventAttendance(handle.db, event.id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });
    await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: membro.discordId, presenceBp: 0 }], actorUserId: owner.id });

    const again = await payEventAttendance(handle.db, event.id, { actorUserId: owner.id });
    expect(again).toMatchObject({ ok: true, alreadyPaid: true, preview: { total: 14n } });
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(14n);
    expect(await listLedgerEntriesByReference(handle.db, "event", event.id)).toHaveLength(1);
  });

  it("rascunho de split criado depois do pagamento usa a presença editada (fix)", async () => {
    const owner = await nextUser();
    const membro = await nextUser();
    const { event, startedAt } = await finishedEvent(owner.id, "chan-split-edit", [{ userId: membro.id, roleName: "Tank" }]);
    await voice(membro.discordId, "chan-split-edit", startedAt, new Date(startedAt.getTime() + HOUR));
    await setEventRoleBuffunfa(handle.db, event.id, await slotIdOf(event.id, "Tank"), 9n);
    expect(await payEventAttendance(handle.db, event.id, { actorUserId: owner.id })).toMatchObject({ ok: true, alreadyPaid: false });

    expect((await setEventPresence(handle.db, event.id, { entries: [{ discordUserId: membro.discordId, presenceBp: 5_000 }], actorUserId: owner.id })).ok).toBe(true);
    const created = await createLootSplit(handle.db, { eventId: event.id, totalSilver: 1_000n, fee: { type: "percent", value: 0n }, createdBy: owner.id });
    if (!created.ok) throw new Error(created.reason);
    expect(created.split.lines.find((l) => l.discordUserId === membro.discordId)).toMatchObject({ presenceBp: 5_000 });
  });

  /** Evento parado no estado pedido, criado pelo caller. Não paga nada: só serve de cenário para o prêmio. */
  const eventIn = async (owner: string, status: "draft" | "open" | "closed" | "running" | "finished" | "cancelled" | "archived"): Promise<string> => {
    const created = await createEvent(handle.db, { templateId, name: `Evento ${++seq}`, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    const path: Record<typeof status, string[]> = {
      draft: [],
      open: ["open"],
      closed: ["open", "closed"],
      running: ["open", "running"],
      finished: ["open", "running", "finished"],
      cancelled: ["cancelled"],
      archived: ["open", "running", "finished", "archived"],
    };
    for (const step of path[status]) {
      const moved = await applyEventTransition(handle.db, id, step as never);
      if (!moved.ok) throw new Error(`não foi para ${step}`);
    }
    return id;
  };

  it("devolve só as roles cujo valor mudou, com antes e depois; valor igual não é mudança (TASK-090, ME1)", async () => {
    const owner = await nextUser();
    const { event } = await finishedEvent(owner.id, "chan-troca");
    // Lote: Tank saía de 10 e Healer de 0, então as duas mudam.
    const lote = await setEventRoleBuffunfa(handle.db, event.id, null, 77n);
    expect(lote).toMatchObject({ ok: true, roles: 2 });
    if (!lote.ok) throw new Error("lote");
    expect(lote.changes.map((c) => [c.name, c.before, c.after]).sort()).toEqual([
      ["Healer", 0n, 77n],
      ["Tank", 10n, 77n],
    ]);
    // Mesmo valor na role: a operação é aceita, mas nenhuma role mudou de verdade.
    const tankSlot = await slotIdOf(event.id, "Tank");
    expect(await setEventRoleBuffunfa(handle.db, event.id, tankSlot, 77n)).toMatchObject({ ok: true, roles: 1, changes: [] });
    // Individual com valor novo: uma role, com o anterior 77.
    const um = await setEventRoleBuffunfa(handle.db, event.id, tankSlot, 120n);
    expect(um).toMatchObject({ ok: true, roles: 1 });
    if (!um.ok) throw new Error("um");
    expect(um.changes).toEqual([{ slotId: tankSlot, name: "Tank", before: 77n, after: 120n }]);
  });

  it("o prêmio muda em rascunho, aberto, fechado, em andamento e finalizado, até pagar (TASK-090, ME1)", async () => {
    const owner = await nextUser();
    for (const status of ["draft", "open", "closed", "running", "finished"] as const) {
      const id = await eventIn(owner.id, status);
      const result = await setEventRoleBuffunfa(handle.db, id, null, 33n);
      expect(result, status).toMatchObject({ ok: true, roles: 2 });
      expect((await getEvent(handle.db, id))!.roles.map((r) => r.buffunfaValue)).toEqual(["33", "33"]);
    }
  });

  it("cancelado e arquivado recusam com not_editable e não mudam nada (TASK-090, ME1)", async () => {
    const owner = await nextUser();
    const cancelado = await eventIn(owner.id, "cancelled");
    const arquivado = await eventIn(owner.id, "archived");
    expect(await setEventRoleBuffunfa(handle.db, cancelado, null, 9n)).toEqual({ ok: false, reason: "not_editable", status: "cancelled" });
    expect(await setEventRoleBuffunfa(handle.db, arquivado, null, 9n)).toEqual({ ok: false, reason: "not_editable", status: "archived" });
    expect((await getEvent(handle.db, cancelado))!.roles.map((r) => r.buffunfaValue)).toEqual(["10", "0"]);
    expect((await getEvent(handle.db, arquivado))!.roles.map((r) => r.buffunfaValue)).toEqual(["10", "0"]);
  });
});
