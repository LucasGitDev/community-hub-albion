import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { banUser, createDb, listNickSyncFailuresOfUser, recordNickSyncFailure, requestNick, runMigrations, setGameNick, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { ALBION_PLAYER_LOOKUP } from "../members/albion-lookup.token.js";
import { OfficialNickService } from "../members/official-nick.service.js";
import { NickDecisionService } from "../members/nick-decision.service.js";
import { BAN_ROLE_BUDGET_MS, DISCORD_CALL_TIMEOUT_MS } from "../members/ban-role-removal.service.js";
import { NickSyncRetryService } from "./nick-sync-retry.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { DISCORD_GUILD_GATEWAY, type DiscordGuildGateway } from "./discord-guild.gateway.js";
import { DiscordMemberSync, DISCORD_MEMBER_ROLE_ID } from "./discord-member-sync.service.js";
import { DiscordNickSync } from "./discord-nick-sync.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de falha de nick não podem ser pulados");

const ROLE = "323456789012345678";
const CALL_TIMEOUT_MS = 60;
const discordError = (code: number | string, message = "erro do Discord") => Object.assign(new Error(message), { code });

/**
 * Falha de apelido e cargo Membro no Discord (TASK-106), com Postgres real e gateway falso. Cobre os motivos, o prazo
 * por chamada, banido, nick trocado no meio, duas tentativas juntas e a timeline (uma linha por passada).
 */
describe.skipIf(!baseUrl)("falha de nick no Discord: apelido e cargo (TASK-106)", () => {
  let handle: DbHandle;
  let decisions: NickDecisionService;
  let sync: DiscordMemberSync;
  let retry: NickSyncRetryService;
  let close: () => Promise<void>;
  const timeline = new FakeTimelinePublisher();
  const gateway = {
    setNickname: vi.fn<DiscordGuildGateway["setNickname"]>(),
    addRole: vi.fn<DiscordGuildGateway["addRole"]>(),
    removeRole: vi.fn<DiscordGuildGateway["removeRole"]>(),
    readMemberRoles: vi.fn<DiscordGuildGateway["readMemberRoles"]>(),
  };
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_nick_sync_failures`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const moduleRef = await Test.createTestingModule({
      providers: [
        NickDecisionService,
        OfficialNickService,
        DiscordNickSync,
        DiscordMemberSync,
        NickSyncRetryService,
        { provide: DB_HANDLE, useValue: handle },
        { provide: ALBION_PLAYER_LOOKUP, useValue: { lookup: async () => ({ status: "disabled" }) } },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: DISCORD_GUILD_GATEWAY, useValue: gateway },
        { provide: DISCORD_MEMBER_ROLE_ID, useValue: () => ROLE },
        { provide: DISCORD_CALL_TIMEOUT_MS, useValue: CALL_TIMEOUT_MS },
        { provide: BAN_ROLE_BUDGET_MS, useValue: 5_000 },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    decisions = moduleRef.get(NickDecisionService);
    sync = moduleRef.get(DiscordMemberSync);
    retry = moduleRef.get(NickSyncRetryService);
    close = () => app.close();
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.entries.length = 0;
    gateway.setNickname.mockReset().mockResolvedValue(undefined);
    gateway.addRole.mockReset().mockResolvedValue(undefined);
    gateway.removeRole.mockReset().mockResolvedValue(undefined);
  });

  async function pessoa(nick: string) {
    seq++;
    const discordId = `5100000000000000${String(seq).padStart(2, "0")}`;
    const staff = await upsertUserByDiscordId(handle.db, { discordId: `6100000000000000${String(seq).padStart(2, "0")}`, discordUsername: `staff${seq}` });
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${seq}`, displayName: `Pessoa ${seq}` });
    const { request } = await requestNick(handle.db, user.id, nick);
    return { discordId, user, staff, request };
  }

  const falhas = (userId: string) => listNickSyncFailuresOfUser(handle.db, userId);
  const sumario = (userId: string) => falhas(userId).then((rows) => rows.map((r) => `${r.action}:${r.reason}`));

  describe("motivos e gravação", () => {
    it.each([
      ["permissão do bot (50013)", discordError(50013), "bot_permission"],
      ["dono do servidor", discordError("GUILD_OWNER_NICKNAME"), "guild_owner"],
      ["fora do servidor (10007)", discordError(10007), "not_in_guild"],
      ["erro qualquer", new Error("socket hang up"), "other"],
    ])("apelido recusado por %s grava o motivo estável e o cargo segue", async (_label, error, reason) => {
      gateway.setNickname.mockRejectedValueOnce(error);
      const p = await pessoa(`Nick${seq}a`);
      expect((await decisions.approve(p.request.id, p.staff.id)).ok).toBe(true);
      expect(await sumario(p.user.id)).toEqual([`nickname:${reason}`]);
      expect(gateway.addRole).toHaveBeenCalledWith(p.discordId, ROLE, expect.any(String));
    });

    it("cargo recusado grava a falha de cargo, o apelido aplicado não gera linha", async () => {
      gateway.addRole.mockRejectedValueOnce(discordError(50013));
      const p = await pessoa(`Cargo${seq}`);
      await decisions.approve(p.request.id, p.staff.id);
      expect(await sumario(p.user.id)).toEqual(["member_role:bot_permission"]);
    });

    it("aprovação continua gravada mesmo com as duas ações recusadas (AC#3)", async () => {
      gateway.setNickname.mockRejectedValueOnce(discordError(50013));
      gateway.addRole.mockRejectedValueOnce(discordError(10007));
      const p = await pessoa(`Ambos${seq}`);
      const result = await decisions.approve(p.request.id, p.staff.id);
      expect(result).toMatchObject({ ok: true, request: { status: "approved" } });
      expect(await sumario(p.user.id)).toEqual(["nickname:bot_permission", "member_role:not_in_guild"]);
    });

    it("aprovação nova com sucesso apaga a falha antiga da mesma pessoa e ação", async () => {
      gateway.setNickname.mockRejectedValueOnce(discordError(50013));
      const p = await pessoa(`Velha${seq}`);
      await decisions.approve(p.request.id, p.staff.id);
      expect(await sumario(p.user.id)).toEqual(["nickname:bot_permission"]);

      const { request } = await requestNick(handle.db, p.user.id, `Nova${seq}`);
      await decisions.approve(request.id, p.staff.id);
      expect(await sumario(p.user.id)).toEqual([]);
    });
  });

  describe("prazo por chamada", () => {
    it("chamada que não responde vira falha por prazo e a aprovação responde no tempo", async () => {
      gateway.setNickname.mockImplementationOnce(() => new Promise<void>(() => {}));
      const p = await pessoa(`Lenta${seq}`);
      const started = Date.now();
      const result = await decisions.approve(p.request.id, p.staff.id);
      expect(result.ok).toBe(true);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(await sumario(p.user.id)).toEqual(["nickname:timeout"]);
    });
  });

  describe("banido e nick trocado no meio", () => {
    it("banido não recebe cargo, não é falha e a linha de cargo não aparece", async () => {
      const p = await pessoa(`Ban${seq}`);
      await banUser(handle.db, { userId: p.user.id, actorId: p.staff.id, reason: "motivo do teste" });
      await sync.sync({ decision: "approved", request: p.request, previousGameNick: null, deciderUserId: p.staff.id } as never);
      expect(gateway.addRole).not.toHaveBeenCalled();
      expect(await sumario(p.user.id)).toEqual([]);
    });

    it("a nova tentativa aplica o nick vigente do banco, nunca o do pedido antigo", async () => {
      const p = await pessoa(`Antigo${seq}`);
      await setGameNick(handle.db, p.user.id, "Vigente");
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "nickname", requestId: p.request.id, reason: "other" });
      const result = await retry.retry(p.user.id, p.staff.id);
      expect(result.ok).toBe(true);
      expect(gateway.setNickname).toHaveBeenCalledWith(p.discordId, "Vigente", expect.any(String));
      expect(gateway.setNickname).not.toHaveBeenCalledWith(p.discordId, `Antigo${seq}`, expect.any(String));
    });
  });

  describe("nova tentativa", () => {
    it("deu certo: a pessoa sai da lista (person null) e a timeline registra uma linha", async () => {
      const p = await pessoa(`Ok${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "member_role", requestId: p.request.id, reason: "other" });
      const result = await retry.retry(p.user.id, p.staff.id);
      expect(result).toEqual({ ok: true, person: null, results: [{ action: "member_role", outcome: "applied" }] });
      expect(await sumario(p.user.id)).toEqual([]);
      expect(timeline.ofAction("account.nick_sync_retried")).toHaveLength(1);
    });

    it("falhou de novo: o motivo muda e a tentativa soma", async () => {
      const p = await pessoa(`Nao${seq}`);
      await setGameNick(handle.db, p.user.id, `Vig${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "nickname", requestId: p.request.id, reason: "timeout" });
      gateway.setNickname.mockRejectedValueOnce(discordError(50013));
      const result = await retry.retry(p.user.id, p.staff.id);
      expect(result).toMatchObject({ ok: true, person: { userId: p.user.id, items: [{ action: "nickname", reason: "bot_permission", attempts: 2 }] } });
      const line = timeline.only("account.nick_sync_retried");
      expect(line.details?.[0]).toMatchObject({ name: "Apelido" });
    });

    it("ajuste 3: banido que entra no meio da nova tentativa vira 'não dado: conta banida', nunca 'aplicado'", async () => {
      const p = await pessoa(`Meio${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "member_role", requestId: p.request.id, reason: "other" });
      gateway.addRole.mockImplementationOnce(async () => {
        await banUser(handle.db, { userId: p.user.id, actorId: p.staff.id, reason: "banido no meio da tentativa" });
      });
      const result = await retry.retry(p.user.id, p.staff.id);
      expect(result).toEqual({ ok: true, person: null, results: [{ action: "member_role", outcome: "banned" }] });
      expect(timeline.only("account.nick_sync_retried").details).toEqual([{ name: "Cargo Membro", value: "não dado porque a conta está banida" }]);
    });

    it("ajuste 3: ação sem apelido vigente vira 'nada a aplicar', não 'aplicado'", async () => {
      const p = await pessoa(`Sem${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "nickname", requestId: p.request.id, reason: "other" });
      const result = await retry.retry(p.user.id, p.staff.id);
      expect(result).toEqual({ ok: true, person: null, results: [{ action: "nickname", outcome: "skipped" }] });
      expect(timeline.only("account.nick_sync_retried").details).toEqual([{ name: "Apelido", value: "nada a aplicar" }]);
    });

    it("banido: recusa, não chama o Discord e não mexe na lista", async () => {
      const p = await pessoa(`Preso${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "member_role", requestId: p.request.id, reason: "other" });
      await banUser(handle.db, { userId: p.user.id, actorId: p.staff.id, reason: "motivo do teste" });
      expect(await retry.retry(p.user.id, p.staff.id)).toEqual({ ok: false, reason: "banned" });
      expect(gateway.addRole).not.toHaveBeenCalled();
      expect(await sumario(p.user.id)).toEqual(["member_role:other"]);
    });

    it("duas tentativas ao mesmo tempo não se atropelam: o Discord recebe uma chamada só", async () => {
      const p = await pessoa(`Dupla${seq}`);
      await setGameNick(handle.db, p.user.id, `Dupla${seq}`);
      await recordNickSyncFailure(handle.db, { userId: p.user.id, action: "nickname", requestId: p.request.id, reason: "other" });
      gateway.setNickname.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 15)));
      const [a, b] = await Promise.all([retry.retry(p.user.id, p.staff.id), retry.retry(p.user.id, p.staff.id)]);
      expect(gateway.setNickname).toHaveBeenCalledTimes(1);
      expect(a).toEqual({ ok: true, person: null, results: [{ action: "nickname", outcome: "applied" }] });
      expect(b).toEqual({ ok: true, person: null, results: [] });
      gateway.setNickname.mockReset().mockResolvedValue(undefined);
    });
  });

  describe("timeline: uma linha por passada", () => {
    it("aprovação com as duas ações recusadas publica uma falha com quem, o quê e o motivo", async () => {
      gateway.setNickname.mockRejectedValueOnce(discordError(50013));
      gateway.addRole.mockRejectedValueOnce(discordError(10007));
      const p = await pessoa(`Linha${seq}`);
      await decisions.approve(p.request.id, p.staff.id);
      const entry = timeline.only("account.nick_sync_failed");
      expect(entry.actor).toMatchObject({ kind: "user", userId: p.staff.id });
      expect(entry.target).toMatchObject({ id: p.user.id });
      expect(entry.recordId).toBe(p.request.id);
      expect(entry.details).toHaveLength(2);
      expect(entry.details?.[0]?.name).toBe("Apelido");
      expect(entry.details?.[1]?.name).toBe("Cargo Membro");
      // Timeline sem pontuação dobrada nem parênteses: o texto do motivo sai sem o ponto final.
      expect(entry.details?.[0]?.value).toBe("O Discord recusou: o bot não tem permissão, ou o cargo dele está abaixo do cargo Membro ou do membro. Confira Gerenciar Apelidos e Gerenciar Cargos");
      expect(entry.details?.[1]?.value).toBe("A pessoa não está mais no servidor do Discord");
    });

    it("aprovação sem falha não publica nada de falha", async () => {
      const p = await pessoa(`Limpa${seq}`);
      await decisions.approve(p.request.id, p.staff.id);
      expect(timeline.ofAction("account.nick_sync_failed")).toEqual([]);
    });
  });
});
