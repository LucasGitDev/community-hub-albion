import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createManualEntry, findBlacklistMatches, findUserByGameNick, getNickStatus, requestNick, runMigrations, schema, updateMemberProfile, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { AlbionLookupResult } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";
import { AlbionCheckService } from "./albion-check.service.js";
import { AccountService } from "./account.service.js";
import { NICK_CORRECTION_SYNC } from "./nick-correction-sync.token.js";
import { NickCorrectionService } from "./nick-correction.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da correção de nick não podem ser pulados");

const checkedAt = "2026-09-15T00:00:00.000Z";
const found = (name: string): AlbionLookupResult => ({ status: "found", region: "americas", playerId: "p-1", name, guildName: null, checkedAt });

describe.skipIf(!baseUrl)("correção da grafia de quem já está cadastrado (TASK-118, item 5 e 6)", () => {
  let handle: DbHandle;
  let close: () => Promise<void>;
  let correction: NickCorrectionService;
  let albionCheck: AlbionCheckService;
  let sync: { exclusive: ReturnType<typeof vi.fn>; attempt: ReturnType<typeof vi.fn> };
  let seq = 0;
  const timeline = new FakeTimelinePublisher();
  const albion = { lookup: vi.fn<(nick: string) => Promise<AlbionLookupResult>>() };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_nick_correction`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    sync = {
      exclusive: vi.fn((_userId: string, job: () => Promise<unknown>) => job()),
      attempt: vi.fn(async () => ({ kind: "applied" as const })),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AccountService,
        NickCorrectionService,
        AlbionCheckService,
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: ALBION_PLAYER_LOOKUP, useValue: albion },
        { provide: NICK_CORRECTION_SYNC, useValue: sync },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    correction = moduleRef.get(NickCorrectionService);
    albionCheck = moduleRef.get(AlbionCheckService);
    close = () => app.close();
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    sync.exclusive.mockClear();
    sync.attempt.mockReset().mockResolvedValue({ kind: "applied" });
    albion.lookup.mockReset().mockResolvedValue({ status: "disabled" });
  });

  async function member(gameNick: string | null) {
    seq++;
    const discordId = `55000000000000${String(seq).padStart(4, "0")}`;
    const u = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `c${seq}` });
    if (gameNick) await handle.db.update(schema.users).set({ gameNick }).where(eq(schema.users.id, u.id));
    return u;
  }

  const storedNick = async (userId: string) => (await getNickStatus(handle.db, userId)).gameNick;

  it("grava a grafia do jogo e publica o nick anterior e o novo na timeline", async () => {
    const u = await member("erijj");
    const outcome = await correction.correct(u.id, found("Erijj"), null);
    expect(outcome).toMatchObject({ changed: true, gameNick: "Erijj" });
    expect(await storedNick(u.id)).toBe("Erijj");
    const entry = timeline.only("account.nick_corrected");
    expect(entry.details).toEqual([
      { name: "Nick anterior", value: "erijj" },
      { name: "Nick novo", value: "Erijj" },
    ]);
    expect(entry.target).toMatchObject({ id: u.id });
    expect(entry.actor).toEqual({ kind: "system", name: "automático" });
  });

  it("quem pediu aparece como ator, quando há um", async () => {
    const u = await member("erijj");
    const staff = await member(null);
    await correction.correct(u.id, found("Erijj"), staff.id);
    expect(timeline.only("account.nick_corrected").actor).toMatchObject({ kind: "user", userId: staff.id });
  });

  it("é idempotente: a segunda conferência não muda nada e não publica de novo", async () => {
    const u = await member("erijj");
    await correction.correct(u.id, found("Erijj"), null);
    const again = await correction.correct(u.id, found("Erijj"), null);
    expect(again).toMatchObject({ changed: false, gameNick: "Erijj" });
    expect(timeline.ofAction("account.nick_corrected")).toHaveLength(1);
    expect(sync.attempt).toHaveBeenCalledTimes(1);
  });

  it("nick de letras diferentes nunca é trocado, nem com o Albion achando outro jogador", async () => {
    const u = await member("erijj");
    expect(await correction.correct(u.id, found("Erijk"), null)).toMatchObject({ changed: false, gameNick: "erijj" });
    expect(await correction.correct(u.id, { status: "not_found", region: "americas", checkedAt }, null)).toMatchObject({ changed: false });
    expect(await correction.correct(u.id, { status: "unavailable", region: "americas", checkedAt }, null)).toMatchObject({ changed: false });
    expect(await correction.correct(u.id, { status: "disabled" }, null)).toMatchObject({ changed: false });
    expect(await storedNick(u.id)).toBe("erijj");
    expect(timeline.ofAction("account.nick_corrected")).toHaveLength(0);
  });

  it("aplica o apelido no Discord dentro da fila da pessoa, sem deixar pendência", async () => {
    const u = await member("erijj");
    const discordId = (await handle.db.select({ d: schema.users.discordId }).from(schema.users).where(eq(schema.users.id, u.id)))[0]!.d;
    await requestNick(handle.db, u.id, "erijj");
    await correction.correct(u.id, found("Erijj"), null);
    expect(sync.exclusive).toHaveBeenCalledWith(u.id, expect.any(Function));
    expect(sync.attempt).toHaveBeenCalledWith(expect.objectContaining({ userId: u.id, discordId, action: "nickname" }));
    expect(await handle.db.select().from(schema.nickSyncFailures).where(eq(schema.nickSyncFailures.userId, u.id))).toHaveLength(0);
  });

  it("recusa do Discord vira pendência em nick_sync_failures, ligada ao último pedido, e vai para a timeline", async () => {
    const u = await member("erijj");
    const { request } = await requestNick(handle.db, u.id, "erijj");
    sync.attempt.mockResolvedValue({ kind: "failed", reason: "bot_permission" });
    await correction.correct(u.id, found("Erijj"), null);
    const rows = await handle.db.select().from(schema.nickSyncFailures).where(eq(schema.nickSyncFailures.userId, u.id));
    expect(rows).toMatchObject([{ action: "nickname", reason: "bot_permission", requestId: request.id }]);
    expect(timeline.only("account.nick_sync_failed").details).toEqual([{ name: "Apelido", value: expect.any(String) }]);
  });

  it("recusa do Discord sem pedido anterior (membro importado): não grava pendência, mas a timeline mostra a falha", async () => {
    const u = await member("erijj");
    sync.attempt.mockResolvedValue({ kind: "failed", reason: "timeout" });
    await expect(correction.correct(u.id, found("Erijj"), null)).resolves.toMatchObject({ changed: true });
    expect(await handle.db.select().from(schema.nickSyncFailures).where(eq(schema.nickSyncFailures.userId, u.id))).toHaveLength(0);
    expect(timeline.only("account.nick_sync_failed")).toBeDefined();
  });

  it("banido: corrige o banco e não mexe no Discord", async () => {
    const u = await member("erijj");
    await handle.db.update(schema.users).set({ bannedAt: new Date(), banReason: "teste" }).where(eq(schema.users.id, u.id));
    await correction.correct(u.id, found("Erijj"), null);
    expect(await storedNick(u.id)).toBe("Erijj");
    expect(sync.attempt).not.toHaveBeenCalled();
    expect(timeline.only("account.nick_corrected")).toBeDefined();
  });

  it("Discord lança erro: a correção segue gravada e nada escapa", async () => {
    const u = await member("erijj");
    sync.attempt.mockRejectedValue(new Error("boom"));
    await expect(correction.correct(u.id, found("Erijj"), null)).resolves.toMatchObject({ changed: true, gameNick: "Erijj" });
    expect(await storedNick(u.id)).toBe("Erijj");
  });

  it("recheck do admin devolve o nick vigente e corrige a grafia", async () => {
    const u = await member("erijj");
    albion.lookup.mockResolvedValue(found("Erijj"));
    const out = await albionCheck.recheck(u.id, null);
    expect(out).toMatchObject({ albion: { status: "found" }, gameNick: "Erijj" });
    expect(await storedNick(u.id)).toBe("Erijj");
  });

  describe("comparações por nick continuam sem caixa depois da correção (item 7)", () => {
    it("indicação, blacklist e unicidade encontram o nick com a grafia nova", async () => {
      // Nick exclusivo deste teste: o banco é compartilhado pelo arquivo inteiro.
      const u = await member("item7nick");
      const other = await member("Outra7");
      await createManualEntry(handle.db, {
        actorId: other.id,
        displayName: "Entrada",
        publicText: null,
        internalNote: null,
        identifiers: [{ kind: "game_nick", value: "item7nick", normalizedValue: "item7nick" }],
      });
      await correction.correct(u.id, found("Item7Nick"), null);
      expect(await storedNick(u.id)).toBe("Item7Nick");
      expect((await findUserByGameNick(handle.db, "ITEM7NICK"))?.id).toBe(u.id);
      expect(await findBlacklistMatches(handle.db, { names: ["ITEM7NICK"] })).toHaveLength(1);
      // Unicidade: outro membro não pega o nick só mudando a caixa.
      expect(await updateMemberProfile(handle.db, other.id, { nick: "ITEM7NICK", guildTag: null })).toEqual({ ok: false, reason: "nick_taken" });
    });
  });
});
