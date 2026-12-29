import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimStaleWithdrawals,
  createDb,
  getDmNoticesEnabled,
  getMemberNoticeRecipient,
  releaseStaleWithdrawalAlerts,
  runMigrations,
  setDmNoticesEnabled,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";
import { withdrawals } from "./schema.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de avisos no privado não podem ser pulados");

/**
 * Avisos no privado e saques parados (TASK-109) no Postgres real: a preferência, a leitura do destinatário e a
 * reserva atômica do aviso de saque parado precisam do banco. Um mock não provaria o WHERE condicional.
 */
describe.skipIf(!baseUrl)("avisos no privado e saque parado (TASK-109, Postgres real)", () => {
  let handle: DbHandle;
  const now = new Date("2026-12-10T12:00:00.000Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_notices`;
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

  it("preferência nasce ligada, desliga e liga de volta; usuário inexistente fica de fora", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "2001", discordUsername: "membro.a" });
    expect(await getDmNoticesEnabled(handle.db, user.id)).toBe(true);
    expect(await setDmNoticesEnabled(handle.db, user.id, false)).toBe(false);
    expect(await getDmNoticesEnabled(handle.db, user.id)).toBe(false);
    expect(await setDmNoticesEnabled(handle.db, user.id, true)).toBe(true);
    expect(await setDmNoticesEnabled(handle.db, "00000000-0000-4000-8000-000000000000", false)).toBeNull();
  });

  it("o destinatário traz o Discord, o banimento, a saída da guilda e a preferência", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "2002", discordUsername: "membro.b" });
    await setDmNoticesEnabled(handle.db, user.id, false);
    await handle.db.execute(sql`update users set left_guild_at = now() where id = ${user.id}`);
    const recipient = await getMemberNoticeRecipient(handle.db, user.id);
    expect(recipient).toMatchObject({ userId: user.id, discordId: "2002", dmNoticesEnabled: false, bannedAt: null });
    expect(recipient?.leftGuildAt).toBeInstanceOf(Date);
    expect(await getMemberNoticeRecipient(handle.db, "00000000-0000-4000-8000-000000000001")).toBeNull();
  });

  it("saque com mais de 24 h e sem aviso é marcado uma vez; a segunda passada não o pega de novo", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "2003", discordUsername: "membro.c" });
    const [old] = await handle.db.insert(withdrawals).values({ userId: user.id, amount: 1000n, createdAt: hoursAgo(25) }).returning({ id: withdrawals.id });
    const [edge] = await handle.db.insert(withdrawals).values({ userId: user.id, amount: 2000n, createdAt: hoursAgo(24) }).returning({ id: withdrawals.id });
    const cutoff = hoursAgo(24);

    const first = await claimStaleWithdrawals(handle.db, { olderThan: cutoff, now });
    expect(first.map((w) => w.id)).toEqual([old!.id]);
    expect(await claimStaleWithdrawals(handle.db, { olderThan: cutoff, now })).toEqual([]);

    // Na borda exata (24 h) ainda não é "mais de 24 h": a passada seguinte, mais tarde, pega.
    const later = await claimStaleWithdrawals(handle.db, { olderThan: hoursAgo(0), now: hoursAgo(0) });
    expect(later.map((w) => w.id)).toContain(edge!.id);
  });

  it("aviso desfeito volta a ser pego pela próxima passada; saque que já não está pendente não volta", async () => {
    const user = await upsertUserByDiscordId(handle.db, { discordId: "2004", discordUsername: "membro.d" });
    const [w] = await handle.db.insert(withdrawals).values({ userId: user.id, amount: 500n, createdAt: hoursAgo(30) }).returning({ id: withdrawals.id });
    const cutoff = hoursAgo(24);
    const [claimed] = await claimStaleWithdrawals(handle.db, { olderThan: cutoff, now });
    expect(claimed?.id).toBe(w!.id);

    await releaseStaleWithdrawalAlerts(handle.db, [w!.id]);
    const retried = await claimStaleWithdrawals(handle.db, { olderThan: cutoff, now });
    expect(retried.map((x) => x.id)).toEqual([w!.id]);

    await handle.db.execute(sql`update withdrawals set status = 'rejected', decided_at = now(), decided_by = ${user.id}, decision_note = 'motivo' where id = ${w!.id}`);
    await releaseStaleWithdrawalAlerts(handle.db, [w!.id]);
    const [row] = await handle.db.select({ stale: withdrawals.staleAlertAt }).from(withdrawals).where(eq(withdrawals.id, w!.id));
    expect(row?.stale).not.toBeNull();
  });
});
