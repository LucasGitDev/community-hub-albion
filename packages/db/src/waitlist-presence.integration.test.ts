import { eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addLateEventSignup,
  applyEventTransition,
  createDb,
  createEvent,
  createLootSplit,
  getLedgerBalance,
  joinEventRole,
  listEventPresence,
  listEventRoles,
  loadLootSplits,
  migrationsFolder,
  openVoiceSession,
  payEventAttendance,
  previewEventAttendance,
  removeEventSignup,
  runMigrations,
  saveEventTemplate,
  schema,
  setEventPresence,
  setEventRoleBuffunfa,
  setEventVoiceChannelId,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

/**
 * ME9 (TASK-115): quem ficou na lista de espera e nunca foi aceito conta 0% no acerto e na Buffunfa,
 * salvo edição do caller. Evento finalizado antes da TASK-115 (`waitlist_presence_counts = true`) segue
 * a regra antiga. Postgres real, com a migration 0037 aplicada de verdade.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de espera não podem ser pulados");

const MIN = 60_000;
const NO_FEE = { type: "percent", value: 0n } as const;
const START = new Date("2026-04-10T20:00:00.000Z");
const FINISH = new Date("2026-04-10T22:00:00.000Z"); // janela de 120 min
const MID = new Date("2026-04-10T21:00:00.000Z"); // aceite no meio: 60 min antes do fim

describe.skipIf(!baseUrl)("quem ficou na espera conta 0% (ME9, Postgres real)", () => {
  let handle: DbHandle;
  let templateId: string;
  let seq = 0;

  const nextUser = async (): Promise<{ id: string; discordId: string }> => {
    const discordId = `7115000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `espera${seq}` });
    return { id: user.id, discordId };
  };

  /** Sessão de voz fechada no canal, entre dois instantes. */
  const voice = async (discordUserId: string, channelId: string, from: Date, to: Date) => {
    const session = await openVoiceSession(handle.db, { discordUserId, channelId, at: from });
    await handle.db.update(schema.voiceSessions).set({ endedAt: to }).where(eq(schema.voiceSessions.id, session.id));
  };

  /**
   * Cenário com a role Tank de três vagas: três confirmados antes do início (C1 a C3) e duas pessoas na
   * espera (W1 esteve na call inteira; W2 nunca entrou). No meio da call sai C3 (sem voz) e entra A1,
   * que estava na call desde o início e é aceito no meio (PE8: presença conta a partir do aceite).
   * C2 ficou só a primeira metade.
   */
  const scenario = async () => {
    const owner = await nextUser();
    const c1 = await nextUser();
    const c2 = await nextUser();
    const c3 = await nextUser();
    const w1 = await nextUser();
    const w2 = await nextUser();
    const a1 = await nextUser();
    const channel = `ch115-${++seq}`;
    const created = await createEvent(handle.db, {
      templateId,
      name: `Espera ${seq}`,
      description: null,
      startsAt: null,
      signupsCloseAt: null,
      ownerUserId: owner.id,
      createdBy: owner.id,
    });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    const [slot] = await handle.db.select({ id: schema.eventRoleSlots.id }).from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.eventId, id));
    const slotId = slot!.id;

    if (!(await applyEventTransition(handle.db, id, "open")).ok) throw new Error("não abriu");
    for (const userId of [c1.id, c2.id, c3.id]) {
      const joined = await joinEventRole(handle.db, { eventId: id, userId, slotId });
      if (!joined.ok || joined.signup.status !== "confirmed") throw new Error("confirmado esperado");
    }
    for (const userId of [w1.id, w2.id]) {
      const joined = await joinEventRole(handle.db, { eventId: id, userId, slotId });
      if (!joined.ok || joined.signup.status !== "waitlist") throw new Error("espera esperada");
    }
    if (!(await applyEventTransition(handle.db, id, "running")).ok) throw new Error("não iniciou");
    await setEventVoiceChannelId(handle.db, id, channel);
    // Carimbos exatos: a janela de presença é start→finish (Q6).
    await handle.db.update(schema.events).set({ startedAt: START, finishedAt: null }).where(eq(schema.events.id, id));

    const removed = await removeEventSignup(handle.db, { eventId: id, userId: c3.id, actorUserId: owner.id, at: MID });
    if (!removed.ok) throw new Error(removed.reason);
    const accepted = await addLateEventSignup(handle.db, { eventId: id, userId: a1.id, slotId, actorUserId: owner.id, at: MID });
    if (!accepted.ok) throw new Error(accepted.reason);

    await voice(c1.discordId, channel, START, FINISH);
    await voice(c2.discordId, channel, START, MID);
    await voice(w1.discordId, channel, START, FINISH);
    await voice(a1.discordId, channel, START, FINISH);

    if (!(await applyEventTransition(handle.db, id, "finished", { at: FINISH })).ok) throw new Error("não finalizou");
    return { id, owner, c1, c2, c3, w1, w2, a1 };
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_t115`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());

    const tank = (await listEventRoles(handle.db)).find((r) => r.name === "Tank")!;
    const template = await saveEventTemplate(handle.db, {
      name: "Template da espera",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [{ roleId: tank.id, slots: 3, buffunfaMin: 0n, buffunfaMax: 1000n }],
    });
    if (!template.ok) throw new Error(template.reason);
    templateId = template.template.id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  describe("presença de quem está na espera (regra nova)", () => {
    it("confirmado e aceito no meio seguem a medição; espera na call e quem nunca entrou ficam em zero", async () => {
      const s = await scenario();
      const presence = await listEventPresence(handle.db, s.id);
      const row = (discordId: string) => presence.find((p) => p.discordUserId === discordId)!;

      expect(row(s.c1.discordId)).toMatchObject({ signedUp: true, waitlisted: false, presenceBp: 10_000, presenceMs: 120 * MIN });
      expect(row(s.c2.discordId)).toMatchObject({ signedUp: true, waitlisted: false, presenceBp: 5_000, presenceMs: 60 * MIN });
      // Aceito no meio: a presença conta do aceite (60 de 120 min), e não é espera.
      expect(row(s.a1.discordId)).toMatchObject({ signedUp: true, waitlisted: false, presenceBp: 5_000, presenceMs: 60 * MIN });
      // Na espera a call inteira: o tempo continua visível, a presença que vale é zero.
      expect(row(s.w1.discordId)).toMatchObject({ signedUp: true, waitlisted: true, presenceMs: 120 * MIN, measuredPresenceBp: 10_000, presenceBp: 0 });
      // Na espera e nunca entrou na call: zero de ponta a ponta.
      expect(row(s.w2.discordId)).toMatchObject({ signedUp: true, waitlisted: true, presenceMs: 0, presenceBp: 0 });
    });

    it("o caller sobe quem está na espera e zera quem estava na call", async () => {
      const s = await scenario();
      const result = await setEventPresence(handle.db, s.id, {
        entries: [
          { discordUserId: s.w1.discordId, presenceBp: 9_500 },
          { discordUserId: s.c1.discordId, presenceBp: 0 },
        ],
        actorUserId: s.owner.id,
      });
      if (!result.ok) throw new Error(result.reason);
      const row = (discordId: string) => result.present.find((p) => p.discordUserId === discordId)!;
      expect(row(s.w1.discordId)).toMatchObject({ waitlisted: true, presenceBp: 9_500, measuredPresenceBp: 10_000 });
      expect(row(s.c1.discordId)).toMatchObject({ waitlisted: false, presenceBp: 0, measuredPresenceBp: 10_000 });
    });
  });

  describe("acerto: split criado", () => {
    it("a prata fecha o total e quem está na espera sai com 0%", async () => {
      const s = await scenario();
      const created = await createLootSplit(handle.db, { eventId: s.id, totalSilver: 1_000_000n, fee: NO_FEE, createdBy: s.owner.id });
      if (!created.ok) throw new Error(created.reason);
      const { split } = created;
      const byDiscord = new Map(split.lines.map((l) => [l.discordUserId, l]));
      expect(byDiscord.get(s.w1.discordId)).toMatchObject({ shareBp: 0, amount: "0", presenceMs: 120 * MIN, signedUp: true });
      expect(byDiscord.get(s.w2.discordId)).toMatchObject({ shareBp: 0, amount: "0" });
      const paid = split.lines.reduce((sum, l) => sum + BigInt(l.amount), 0n);
      expect(paid + BigInt(split.residualSilver)).toBe(1_000_000n);
      expect(split.lines.reduce((sum, l) => sum + l.shareBp, 0)).toBe(10_000);
    });

    it("o rascunho recalcula quando o caller sobe a espera, e a prata da espera passa a existir", async () => {
      const s = await scenario();
      const created = await createLootSplit(handle.db, { eventId: s.id, totalSilver: 1_000_000n, fee: NO_FEE, createdBy: s.owner.id });
      if (!created.ok) throw new Error(created.reason);
      expect(created.split.lines.find((l) => l.discordUserId === s.w1.discordId)!.amount).toBe("0");

      const edited = await setEventPresence(handle.db, s.id, { entries: [{ discordUserId: s.w1.discordId, presenceBp: 9_500 }], actorUserId: s.owner.id });
      if (!edited.ok) throw new Error(edited.reason);
      const after = (await loadLootSplits(handle.db, [created.split.id])).get(created.split.id)!;
      const line = after.lines.find((l) => l.discordUserId === s.w1.discordId)!;
      expect(line.presenceBp).toBe(9_500);
      expect(BigInt(line.amount)).toBeGreaterThan(0n);
    });
  });

  describe("Buffunfa de comparecimento", () => {
    it("não paga a quem ficou na espera e diz o motivo verdadeiro", async () => {
      const s = await scenario();
      await setEventRoleBuffunfa(handle.db, s.id, null, 100n);
      const paid = await payEventAttendance(handle.db, s.id, { actorUserId: s.owner.id });
      if (!paid.ok) throw new Error(paid.reason);
      const w1 = paid.preview.rows.find((r) => r.key === s.w1.discordId)!;
      expect(w1.skip).toBe("waitlisted");
      expect(w1.amount).toBe(0n);
      expect(await getLedgerBalance(handle.db, s.w1.id, "buffunfa")).toBe(0n);
      expect(await getLedgerBalance(handle.db, s.c1.id, "buffunfa")).toBe(100n);
    });

    it("paga a quem ficou na espera se o caller subir para 90% ou mais antes de pagar", async () => {
      const s = await scenario();
      await setEventRoleBuffunfa(handle.db, s.id, null, 100n);
      const edited = await setEventPresence(handle.db, s.id, { entries: [{ discordUserId: s.w1.discordId, presenceBp: 9_000 }], actorUserId: s.owner.id });
      if (!edited.ok) throw new Error(edited.reason);
      const paid = await payEventAttendance(handle.db, s.id, { actorUserId: s.owner.id });
      if (!paid.ok) throw new Error(paid.reason);
      expect(paid.preview.rows.find((r) => r.key === s.w1.discordId)!.skip).toBeNull();
      expect(await getLedgerBalance(handle.db, s.w1.id, "buffunfa")).toBe(100n);
    });
  });

  describe("evento finalizado antes da TASK-115 mantém a regra antiga", () => {
    it("prévia, rascunho e recibo pago ficam iguais: a espera conta a presença medida", async () => {
      const s = await scenario();
      // Simula o evento que já estava finalizado quando esta versão chegou (a migration marca assim).
      await handle.db.update(schema.events).set({ waitlistPresenceCounts: true }).where(eq(schema.events.id, s.id));
      await setEventRoleBuffunfa(handle.db, s.id, null, 100n);

      const created = await createLootSplit(handle.db, { eventId: s.id, totalSilver: 1_000_000n, fee: NO_FEE, createdBy: s.owner.id });
      if (!created.ok) throw new Error(created.reason);
      const draftBefore = created.split.lines.find((l) => l.discordUserId === s.w1.discordId)!;
      expect(draftBefore).toMatchObject({ presenceBp: 10_000 });
      expect(draftBefore.shareBp).toBeGreaterThan(0);

      // Editar outra pessoa recalcula o rascunho, mas a espera continua com a presença medida.
      const edited = await setEventPresence(handle.db, s.id, { entries: [{ discordUserId: s.c1.discordId, presenceBp: 5_000 }], actorUserId: s.owner.id });
      if (!edited.ok) throw new Error(edited.reason);
      const draftAfter = (await loadLootSplits(handle.db, [created.split.id])).get(created.split.id)!.lines.find((l) => l.discordUserId === s.w1.discordId)!;
      expect(draftAfter.presenceBp).toBe(10_000);
      expect(BigInt(draftAfter.amount)).toBeGreaterThan(0n);

      const preview = await previewEventAttendance(handle.db, s.id);
      const paid = await payEventAttendance(handle.db, s.id, { actorUserId: s.owner.id });
      if (!paid.ok) throw new Error(paid.reason);
      expect(paid.preview.rows).toEqual(preview!.rows);
      expect(paid.preview.rows.find((r) => r.key === s.w1.discordId)).toMatchObject({ skip: null, presenceBp: 10_000 });
      expect(await getLedgerBalance(handle.db, s.w1.id, "buffunfa")).toBe(100n);
    });
  });

  describe("migration 0037 sobre banco com evento finalizado e evento aberto", () => {
    it("marca finalizados como regra antiga e deixa o aberto na regra nova", async () => {
      const target = new URL(baseUrl!);
      const name = `${target.pathname.slice(1)}_t115_mig`;
      target.pathname = `/${name}`;
      const admin = createDb(baseUrl!, { max: 1 });
      await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
      await admin.db.execute(sql.raw(`create database "${name}"`));
      await admin.close();
      await runMigrations(target.toString());
      const local = createDb(target.toString());
      try {
        const tank = (await listEventRoles(local.db)).find((r) => r.name === "Tank")!;
        const template = await saveEventTemplate(local.db, {
          name: "Template da migration",
          description: null,
          minPartySize: 1,
          maxPartySize: null,
          active: true,
          roles: [{ roleId: tank.id, slots: 3, buffunfaMin: 0n, buffunfaMax: 1000n }],
        });
        if (!template.ok) throw new Error(template.reason);
        const owner = await upsertUserByDiscordId(local.db, { discordId: "7115999900000001", discordUsername: "mig" });
        const make = async (label: string) => {
          const created = await createEvent(local.db, {
            templateId: template.template.id,
            name: label,
            description: null,
            startsAt: null,
            signupsCloseAt: null,
            ownerUserId: owner.id,
            createdBy: owner.id,
          });
          if (!created.ok) throw new Error(created.reason);
          return created.event.id;
        };
        const finishedId = await make("Já finalizado");
        const openId = await make("Ainda aberto");
        await applyEventTransition(local.db, openId, "open");
        await applyEventTransition(local.db, finishedId, "open");
        await applyEventTransition(local.db, finishedId, "running");
        await local.db.update(schema.events).set({ startedAt: START, finishedAt: null }).where(eq(schema.events.id, finishedId));
        await applyEventTransition(local.db, finishedId, "finished", { at: FINISH });

        // Volta ao banco anterior à 0037: sem a coluna. Depois aplica o arquivo da migration de verdade,
        // statement a statement (o drizzle separa os statements por este marcador).
        await local.db.execute(sql.raw(`alter table "events" drop column "waitlist_presence_counts"`));
        const file = readFileSync(`${migrationsFolder}/0037_waitlist_presence_counts.sql`, "utf8");
        const statements = file
          .split("--> statement-breakpoint")
          .map((chunk) =>
            chunk
              .split("\n")
              .filter((line) => !line.trimStart().startsWith("--"))
              .join("\n")
              .trim(),
          )
          .filter((chunk) => chunk.length > 0);
        expect(statements).toHaveLength(2);
        for (const statement of statements) await local.db.execute(sql.raw(statement));

        const flags = await local.db.select({ id: schema.events.id, flag: schema.events.waitlistPresenceCounts }).from(schema.events);
        expect(flags.find((f) => f.id === finishedId)!.flag).toBe(true);
        expect(flags.find((f) => f.id === openId)!.flag).toBe(false);
      } finally {
        await local.close();
      }
    }, 60_000);
  });
});
