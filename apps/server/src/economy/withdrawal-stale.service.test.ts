import "reflect-metadata";
import { createDb, grantRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmbedView } from "../domain/embed-view.js";
import { WithdrawalStaleAlertService } from "./withdrawal-stale.service.js";
import type { StaleWithdrawalGateway } from "../bot/stale-withdrawal.gateway.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do saque parado não podem ser pulados");

const NOW = new Date("2026-12-10T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

/** Canal da staff de mentira: guarda os embeds postados, ou falha quando o teste manda. */
class RecordingStaffChannel implements StaleWithdrawalGateway {
  readonly posted: EmbedView[] = [];
  failNext = 0;
  async post(view: EmbedView): Promise<string> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("Discord fora");
    }
    this.posted.push(view);
    return "m";
  }
}

/**
 * Saque parado (TASK-109, decisão 6) no Postgres real: a marca é atômica, então duas passadas simultâneas avisam uma
 * vez, e um envio recusado desfaz a marca para a próxima passada tentar.
 */
describe.skipIf(!baseUrl)("saque parado: aviso à staff (TASK-109)", () => {
  let handle: DbHandle;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_stale`;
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

  async function pendingAt(hours: number, nickSuffix: string, amount = 1000n) {
    const user = await upsertUserByDiscordId(handle.db, { discordId: `9910000000000000${String(++seq).padStart(2, "0")}`, discordUsername: `parado${nickSuffix}` });
    await grantRole(handle.db, user.id, "member");
    await handle.db.execute(sql`insert into withdrawals (user_id, amount, created_at) values (${user.id}, ${amount.toString()}::bigint, ${hoursAgo(hours).toISOString()}::timestamptz)`);
    return user;
  }

  /** Serviço com o relógio do teste; cada teste cria as próprias linhas, então o banco compartilhado não cruza testes. */
  const service = (channel: RecordingStaffChannel) => new WithdrawalStaleAlertService(handle, channel, () => NOW, "https://painel.exemplo");

  it("passada pega só o que passou de 24 h, num embed só, e não repete na passada seguinte", async () => {
    const channel = new RecordingStaffChannel();
    await pendingAt(23.9, "recente");
    await pendingAt(24, "naborda");
    await pendingAt(30, "antigoa");
    await pendingAt(50, "antigob");

    expect(await service(channel).pass()).toBe(2);
    expect(channel.posted).toHaveLength(1);
    const text = channel.posted[0]!.description!;
    expect(text).toContain("paradoantigoa");
    expect(text).toContain("paradoantigob");
    expect(text).not.toContain("parado" + "recente");
    expect(text).not.toContain("parado" + "naborda");

    expect(await service(channel).pass()).toBe(0);
    expect(channel.posted).toHaveLength(1);
  });

  it("duas passadas simultâneas avisam uma vez só", async () => {
    const channel = new RecordingStaffChannel();
    await pendingAt(40, "corrida");
    const svc = service(channel);
    const [a, b] = await Promise.all([svc.pass(), svc.pass()]);
    expect(a + b).toBe(1);
    expect(channel.posted).toHaveLength(1);
  });

  it("Discord recusa: a marca é desfeita e a próxima passada tenta de novo", async () => {
    const channel = new RecordingStaffChannel();
    channel.failNext = 1;
    await pendingAt(26, "recusado");
    expect(await service(channel).pass()).toBe(0);
    expect(channel.posted).toHaveLength(0);
    expect(await service(channel).pass()).toBe(1);
    expect(channel.posted).toHaveLength(1);
  });
});
