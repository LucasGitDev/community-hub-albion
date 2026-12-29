import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, getNickStatus, runMigrations, schema, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { AlbionLookupResult } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { AccountService } from "./account.service.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";
import { NICK_LOOKUP_WAIT, OfficialNickService } from "./official-nick.service.js";
import { NickDecisionService } from "./nick-decision.service.js";
import { NickRegistrationService } from "./nick-registration.service.js";
import { NickRequestService } from "./nick-request.service.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { ReferralService } from "./referral.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da grafia oficial não podem ser pulados");

const checkedAt = "2026-09-15T00:00:00.000Z";
const found = (name: string): AlbionLookupResult => ({ status: "found", region: "americas", playerId: "p-1", name, guildName: "Guilda", checkedAt });
const notFound: AlbionLookupResult = { status: "not_found", region: "americas", checkedAt };
const down: AlbionLookupResult = { status: "unavailable", region: "americas", checkedAt };
const off: AlbionLookupResult = { status: "disabled" };
/** Consulta que nunca responde: o prazo é quem decide. */
const neverAnswers = () => new Promise<AlbionLookupResult>(() => undefined);
/** Relógio falso: o prazo passa na hora, sem esperar 3 s de verdade. */
const deadlinePassed = async () => undefined;
const neverPasses = () => new Promise<void>(() => undefined);
/** Indicador de todo registro de teste (TASK-123): membro ativo com nick aprovado. */
const REFERRER = { nick: "Indicador" } as const;

describe.skipIf(!baseUrl)("grafia oficial do nick na registro e na aprovação (TASK-118, itens 2 e 3)", () => {
  let handle: DbHandle;
  let registration: NickRegistrationService;
  let requests: NickRequestService;
  let decisions: NickDecisionService;
  let close: () => Promise<void>;
  let seq = 0;
  const timeline = new FakeTimelinePublisher();
  const albion = { lookup: vi.fn<(nick: string) => Promise<AlbionLookupResult>>() };
  const wait = vi.fn<(ms: number) => Promise<void>>();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_official_nick`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const moduleRef = await Test.createTestingModule({
      providers: [
        AccountService,
        NickRequestService,
        NickDecisionService,
        NickRegistrationService,
        NickCorrectionService,
        ReferralService,
        OfficialNickService,
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: ALBION_PLAYER_LOOKUP, useValue: albion },
        { provide: NICK_LOOKUP_WAIT, useValue: wait },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    // Indicador membro ativo: todo registro de teste de quem ainda não é membro indica este nick (TASK-123).
    await user(REFERRER.nick);
    registration = moduleRef.get(NickRegistrationService);
    requests = moduleRef.get(NickRequestService);
    decisions = moduleRef.get(NickDecisionService);
    close = () => app.close();
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    albion.lookup.mockReset().mockResolvedValue(off);
    wait.mockReset().mockImplementation(neverPasses);
  });

  async function user(gameNick: string | null = null) {
    seq++;
    const discordId = `54000000000000${String(seq).padStart(4, "0")}`;
    const u = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `g${seq}` });
    if (gameNick) await handle.db.update(schema.users).set({ gameNick }).where(eq(schema.users.id, u.id));
    return u;
  }

  const storedNick = async (userId: string) => (await getNickStatus(handle.db, userId)).gameNick;

  describe("registro (painel e /registrar)", () => {
    it("achou o jogador: o pedido leva a grafia do jogo, mesmo digitado em outra caixa", async () => {
      albion.lookup.mockResolvedValue(found("Erijj"));
      const u = await user();
      const result = await registration.register(u.id, "erijj", REFERRER);
      expect(result).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
      expect(albion.lookup).toHaveBeenCalledWith("erijj");
      expect(wait).toHaveBeenCalledWith(3_000);
    });

    it("não achou: grava o digitado", async () => {
      albion.lookup.mockResolvedValue(notFound);
      const u = await user();
      expect(await registration.register(u.id, "Erijj", REFERRER)).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
    });

    it("API fora do ar: grava o digitado", async () => {
      albion.lookup.mockResolvedValue(down);
      const u = await user();
      expect(await registration.register(u.id, "Erijj", REFERRER)).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
    });

    it("consulta desligada: grava o digitado", async () => {
      albion.lookup.mockResolvedValue(off);
      const u = await user();
      expect(await registration.register(u.id, "Erijj", REFERRER)).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
    });

    it("consulta lenta: passado o prazo de 3 s, grava o digitado sem esperar a resposta", async () => {
      albion.lookup.mockImplementation(neverAnswers);
      wait.mockImplementation(deadlinePassed);
      const u = await user();
      const result = await registration.register(u.id, "erijj", REFERRER);
      expect(result).toMatchObject({ kind: "requested", request: { nick: "erijj" } });
      expect(wait).toHaveBeenCalledWith(3_000);
    });

    it("consulta que lança erro não faz o registro falhar", async () => {
      albion.lookup.mockRejectedValue(new Error("boom"));
      const u = await user();
      expect(await registration.register(u.id, "Erijj", REFERRER)).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
    });

    it("quem já tem o mesmo nick em outra grafia recebe 'já é o seu nick' com a grafia do jogo, e o banco é corrigido", async () => {
      albion.lookup.mockResolvedValue(found("Corrigido7"));
      const u = await user("corrigido7");
      const result = await registration.register(u.id, "CORRIGIDO7", REFERRER);
      expect(result).toEqual({ kind: "same_nick", gameNick: "Corrigido7" });
      expect(await storedNick(u.id)).toBe("Corrigido7");
      expect(timeline.only("account.nick_corrected").details).toEqual([
        { name: "Nick anterior", value: "corrigido7" },
        { name: "Nick novo", value: "Corrigido7" },
      ]);
    });

    it("mesmo nick sem confirmação do Albion: responde com o vigente e não muda nada", async () => {
      albion.lookup.mockResolvedValue(notFound);
      const u = await user("Semconfirma7");
      expect(await registration.register(u.id, "semconfirma7", REFERRER)).toEqual({ kind: "same_nick", gameNick: "Semconfirma7" });
      expect(timeline.ofAction("account.nick_corrected")).toHaveLength(0);
    });

    it("registro do Discord (/registrar) passa pela mesma regra", async () => {
      albion.lookup.mockResolvedValue(found("Erijj"));
      const r = await registration.registerFromDiscord({ discordId: "540000000000009999", discordUsername: "dsc", displayName: null, avatar: null }, "erijj", REFERRER);
      expect(r.result).toMatchObject({ kind: "requested", request: { nick: "Erijj" } });
    });
  });

  describe("aprovação (painel e botão do embed)", () => {
    it("aprovar grava a grafia do jogo no pedido, no nick vigente e na timeline", async () => {
      albion.lookup.mockResolvedValue(found("Erijj"));
      const member = await user();
      const staff = await user();
      const { request } = await requests.request(member.id, "erijj");
      const result = await decisions.approve(request.id, staff.id);
      expect(result).toMatchObject({ ok: true, request: { nick: "Erijj" } });
      expect(await storedNick(member.id)).toBe("Erijj");
      expect(timeline.only("account.nick_approved")).toMatchObject({ summary: "Nick aprovado: Erijj" });
    });

    it("pedido trocado durante a consulta: a aprovação não aceita a grafia de outro nick", async () => {
      const member = await user();
      const staff = await user();
      const { request } = await requests.request(member.id, "erijj");
      albion.lookup.mockImplementation(async () => {
        await requests.request(member.id, "Outro");
        return found("Erijj");
      });
      const result = await decisions.approve(request.id, staff.id);
      expect(result).toMatchObject({ ok: true, request: { nick: "Outro" } });
      expect(await storedNick(member.id)).toBe("Outro");
    });

    it("não achou: aprova o digitado", async () => {
      albion.lookup.mockResolvedValue(notFound);
      const member = await user();
      const staff = await user();
      const { request } = await requests.request(member.id, "Erijj");
      await decisions.approve(request.id, staff.id);
      expect(await storedNick(member.id)).toBe("Erijj");
    });

    it("recusar não consulta o Albion", async () => {
      const member = await user();
      const staff = await user();
      const { request } = await requests.request(member.id, "Erijj");
      await decisions.reject(request.id, staff.id, "motivo");
      expect(albion.lookup).not.toHaveBeenCalled();
    });
  });
});
