import "reflect-metadata";
import type { BanRoleRemovalView } from "@albion-hub/shared";
import { describe, expect, it, vi } from "vitest";
import type { BlacklistService } from "../blacklist/blacklist.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import type { BanRoleRemovalService, BanRoleTarget } from "./ban-role-removal.service.js";
import { MemberBanService, roleDetails } from "./member-ban.service.js";

vi.mock("@albion-hub/db", () => ({
  banUser: vi.fn(),
  unbanUser: vi.fn(),
  getBanStatus: vi.fn(),
  addUserNote: vi.fn().mockResolvedValue({ id: "n1" }),
  listBanRolesOfEpisode: vi.fn(async () => []),
  isBanTargetProtected: vi.fn(async () => false),
  findDiscordIdByUserId: vi.fn(async () => "400000000000000001"),
  listTimelineUsers: vi.fn(async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, { id, name: `nick-${id}`, discordId: `d-${id}` }]))),
}));

const db = await import("@albion-hub/db");
const mocked = db as unknown as {
  banUser: ReturnType<typeof vi.fn>;
  unbanUser: ReturnType<typeof vi.fn>;
  getBanStatus: ReturnType<typeof vi.fn>;
  addUserNote: ReturnType<typeof vi.fn>;
  listBanRolesOfEpisode: ReturnType<typeof vi.fn>;
  isBanTargetProtected: ReturnType<typeof vi.fn>;
  findDiscordIdByUserId: ReturnType<typeof vi.fn>;
  listTimelineUsers: ReturnType<typeof vi.fn>;
};

const handle = { db: {} } as never;
const BANNED_AT = new Date("2026-12-28T12:00:00Z");

const removed = (name: string, roleId: string) => ({ roleId, name, status: "removed" as const, reason: null });
const kept = (name: string, roleId: string, reason: string) => ({ roleId, name, status: "not_removed" as const, reason });

/**
 * Serviço de remoção de mentira: devolve um desfecho fixo e guarda o que foi pedido. `hangs` simula Discord mudo:
 * a resposta sai no prazo (`view`) e a passada nunca termina, então `onDone` nunca roda.
 */
function fakeRoles(view: BanRoleRemovalView, hangs = false) {
  const targets: BanRoleTarget[] = [];
  const service = {
    targets,
    run: vi.fn((target: BanRoleTarget, onDone: (v: BanRoleRemovalView) => Promise<void> | void) => {
      targets.push(target);
      if (hangs) return { view: Promise.resolve(view), done: new Promise<BanRoleRemovalView>(() => {}) };
      const done = Promise.resolve(view).then(async (v) => {
        await onDone(v);
        return v;
      });
      return { view: Promise.resolve(view), done };
    }),
  };
  return service as unknown as BanRoleRemovalService & { targets: BanRoleTarget[] };
}

const COMPLETE: BanRoleRemovalView = {
  outcome: "completed",
  message: "Remoção de cargos concluída.",
  roles: [removed("Diretoria", "r-d"), removed("Membro", "r-m"), kept("Impulsionador", "r-b", "Cargo de integração")],
};

/**
 * Orquestração do banimento (TASK-050, TASK-113). O que importa aqui é a ordem e o que o serviço **não** faz:
 * nada de kick, nada de guild ban, nada de devolver cargo no desbanir.
 */
describe("MemberBanService (TASK-050, TASK-113)", () => {
  function setup(view: BanRoleRemovalView = COMPLETE, hangs = false) {
    for (const fn of [mocked.banUser, mocked.unbanUser, mocked.getBanStatus]) fn.mockReset();
    mocked.getBanStatus.mockResolvedValue(null);
    mocked.addUserNote.mockClear();
    mocked.listBanRolesOfEpisode.mockReset().mockResolvedValue([]);
    mocked.isBanTargetProtected.mockReset().mockResolvedValue(false);
    mocked.findDiscordIdByUserId.mockReset().mockResolvedValue("400000000000000001");
    const timeline = new FakeTimelinePublisher();
    const roles = fakeRoles(view, hangs);
    // A blacklist tem o próprio teste (blacklist.http.test.ts); aqui só interessa o banimento e a timeline dele.
    const blacklist = { announceBan: vi.fn(async () => {}), announceUnban: vi.fn(async () => {}) } as unknown as BlacklistService;
    const service = new MemberBanService(handle, timeline, roles, blacklist);
    return { service, timeline, roles };
  }

  it("banimento ok: passa o banimento ao serviço de cargos e devolve o desfecho na mesma resposta", async () => {
    const { service, roles } = setup();
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 2, bannedAt: BANNED_AT });

    const result = await service.ban("u1", "actor", "roubou o loot do split");
    expect(result).toEqual({ ok: true, bannedAt: BANNED_AT, roleRemoval: COMPLETE });
    expect(roles.targets).toEqual([{ userId: "u1", discordId: "400000000000000001", bannedAt: BANNED_AT }]);
    expect(mocked.addUserNote).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "system", body: "Banido. Motivo: roubou o loot do split" }));
  });

  it("recusa do banco não vira nota, nem passada de cargos, nem publicação", async () => {
    const { service, timeline, roles } = setup();
    mocked.banUser.mockResolvedValue({ ok: false, reason: "last_admin" });
    expect(await service.ban("u1", "actor", "motivo")).toEqual({ ok: false, reason: "last_admin" });
    expect(timeline.entries).toEqual([]);
    expect(roles.run).not.toHaveBeenCalled();
    expect(mocked.addUserNote).not.toHaveBeenCalled();
  });

  it("Discord indisponível vira desfecho, não erro: o banimento vale e a resposta traz o motivo", async () => {
    const unavailable: BanRoleRemovalView = { outcome: "discord_unavailable", message: "Discord indisponível.", roles: [] };
    const { service } = setup(unavailable);
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 1, bannedAt: BANNED_AT });
    await expect(service.ban("u1", "actor", "motivo suficiente")).resolves.toMatchObject({ ok: true, roleRemoval: { outcome: "discord_unavailable" } });
  });

  it("timeline: a linha do banimento sai logo depois do commit, com motivo e sessões, sem esperar os cargos (ajuste 1)", async () => {
    const { service, timeline } = setup();
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 2, bannedAt: BANNED_AT });
    await service.ban("u1", "actor", "roubou o loot do split");
    expect(timeline.only("account.banned")).toEqual({
      action: "account.banned",
      summary: "Banido: nick-u1",
      actor: { kind: "user", userId: "actor", name: "nick-actor", discordId: "d-actor" },
      target: { name: "nick-u1", id: "u1", discordId: "d-u1" },
      details: [
        { name: "Motivo", value: "roubou o loot do split" },
        { name: "Sessões revogadas", value: "2" },
      ],
    });
  });

  it("timeline: Discord que nunca responde ainda gera a linha do banimento, e nenhuma linha de cargos", async () => {
    const stuck: BanRoleRemovalView = { outcome: "in_progress", message: "segundo plano", roles: [] };
    const { service, timeline } = setup(stuck, true);
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 1, bannedAt: BANNED_AT });
    await expect(service.ban("u1", "actor", "motivo suficiente")).resolves.toMatchObject({ ok: true });
    expect(timeline.only("account.banned").details).toEqual([
      { name: "Motivo", value: "motivo suficiente" },
      { name: "Sessões revogadas", value: "1" },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(timeline.ofAction("account.ban_roles_removed")).toEqual([]);
  });

  it("timeline: os cargos saem numa segunda linha com ação própria; remoção que falha leva o motivo", async () => {
    const failed: BanRoleRemovalView = {
      outcome: "completed",
      message: "Remoção de cargos concluída.",
      roles: [removed("Diretoria", "r-d"), kept("Membro", "r-m", "O Discord recusou: o bot não tem permissão para tirar este cargo.")],
    };
    const { service, timeline } = setup(failed);
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 2, bannedAt: BANNED_AT });
    await service.ban("u1", "actor", "roubou o loot do split");
    await vi.waitFor(() => expect(timeline.entries).toHaveLength(2));
    expect(timeline.actions()).toEqual(["account.banned", "account.ban_roles_removed"]);
    expect(timeline.only("account.ban_roles_removed")).toMatchObject({
      summary: "Cargos tirados no banimento: nick-u1",
      details: [
        { name: "Cargos removidos", value: "Diretoria" },
        { name: "Cargos que não saíram", value: "Membro (O Discord recusou: o bot não tem permissão para tirar este cargo.)" },
      ],
    });
  });

  it("timeline: bot desligado sai na segunda linha como 'Cargos', nunca como 'nenhum cargo'", async () => {
    const botOff: BanRoleRemovalView = { outcome: "bot_off", message: "Bot desligado: os cargos não foram verificados.", roles: [] };
    const { service, timeline } = setup(botOff);
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 0, bannedAt: BANNED_AT });
    await service.ban("u1", "actor", "motivo suficiente");
    await vi.waitFor(() => expect(timeline.entries).toHaveLength(2));
    expect(timeline.only("account.ban_roles_removed").details).toEqual([{ name: "Cargos", value: "Bot desligado: os cargos não foram verificados." }]);
  });

  it("timeline: falha ao montar o registro não derruba o banimento", async () => {
    const { service, timeline } = setup();
    mocked.listTimelineUsers.mockRejectedValueOnce(new Error("conexão caiu"));
    vi.spyOn(service["logger"], "warn").mockImplementation(() => {});
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 0, bannedAt: BANNED_AT });
    await expect(service.ban("u1", "actor", "motivo suficiente")).resolves.toMatchObject({ ok: true });
    // Só a linha afetada some (a consulta que falhou era a dela); a operação segue e a linha de cargos sai.
    expect(timeline.ofAction("account.banned")).toEqual([]);
    await vi.waitFor(() => expect(timeline.ofAction("account.ban_roles_removed")).toHaveLength(1));
  });

  it("desbanir grava o motivo antigo na nota, não devolve cargo e traz os que saíram no banimento", async () => {
    const { service } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "roubou o loot", bannedBy: "actor" });
    mocked.unbanUser.mockResolvedValue({ ok: true, discordId: "400000000000000001" });
    mocked.listBanRolesOfEpisode.mockResolvedValue([
      { userId: "u1", roleId: "r-d", roleName: "Diretoria", status: "removed", reason: null },
      { userId: "u1", roleId: "r-b", roleName: "Impulsionador", status: "not_removed", reason: "Cargo de integração" },
    ]);

    const result = await service.unban("u1", "actor");
    expect(result).toEqual({ ok: true, discordId: "400000000000000001", removedRoles: [{ roleId: "r-d", name: "Diretoria", status: "removed", reason: null }] });
    expect(mocked.addUserNote).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ body: "Desbanido. O banimento era por: roubou o loot" }));
  });

  it("desbanir quem não está banido não grava nada", async () => {
    const { service, timeline } = setup();
    mocked.unbanUser.mockResolvedValue({ ok: false, reason: "not_banned" });
    expect(await service.unban("u1", "actor")).toEqual({ ok: false, reason: "not_banned" });
    expect(timeline.entries).toEqual([]);
    expect(mocked.addUserNote).not.toHaveBeenCalled();
  });

  it("timeline: desbanimento publica com o motivo antigo (TASK-077)", async () => {
    const { service, timeline } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "roubou o loot", bannedBy: "actor" });
    mocked.unbanUser.mockResolvedValue({ ok: true, discordId: "400000000000000001" });
    await service.unban("u1", "actor");
    expect(timeline.only("account.unbanned")).toMatchObject({
      summary: "Desbanido: nick-u1",
      actor: { kind: "user", userId: "actor" },
      target: { id: "u1" },
      details: [{ name: "Motivo do banimento", value: "roubou o loot" }],
    });
  });

  it("nova tentativa: refusa quem não está banido em português, sem passada", async () => {
    const { service, roles } = setup();
    mocked.getBanStatus.mockResolvedValue(null);
    expect(await service.retryRoles("u1", "actor")).toEqual({ ok: false, reason: "not_banned" });
    expect(roles.run).not.toHaveBeenCalled();
  });

  it("nova tentativa: staff não mexe em alvo staff ou admin (mesma hierarquia de banir)", async () => {
    const { service, roles } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "motivo", bannedBy: "admin" });
    mocked.isBanTargetProtected.mockResolvedValue(true);
    expect(await service.retryRoles("u1", "staff-actor")).toEqual({ ok: false, reason: "protected_target" });
    expect(roles.run).not.toHaveBeenCalled();
  });

  it("nova tentativa: passa o banimento vigente e publica o resultado como tentativa", async () => {
    const { service, timeline, roles } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "roubou o loot", bannedBy: "admin" });
    const result = await service.retryRoles("u1", "actor");
    expect(result).toEqual({ ok: true, roleRemoval: COMPLETE });
    expect(roles.targets[0]).toEqual({ userId: "u1", discordId: "400000000000000001", bannedAt: BANNED_AT });
    await vi.waitFor(() => expect(timeline.entries).toHaveLength(1));
    expect(timeline.only("account.ban_roles_retried")).toMatchObject({ summary: "Cargos do banido tentados de novo: nick-u1", details: roleDetails(COMPLETE) });
  });

describe("nota de histórico depois do commit (ajuste 2)", () => {
  it("falha da nota no banimento vira log de erro: a linha, a passada e a resposta seguem", async () => {
    const { service, timeline, roles } = setup();
    mocked.addUserNote.mockRejectedValueOnce(new Error("nota caiu"));
    const logged = vi.spyOn(service["logger"], "error").mockImplementation(() => {});
    mocked.banUser.mockResolvedValue({ ok: true, discordId: "400000000000000001", sessionsRevoked: 1, bannedAt: BANNED_AT });

    await expect(service.ban("u1", "actor", "motivo suficiente")).resolves.toMatchObject({ ok: true, roleRemoval: COMPLETE });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("nota"));
    expect(timeline.only("account.banned")).toBeDefined();
    expect(roles.run).toHaveBeenCalledTimes(1);
  });

  it("falha da nota no desbanimento vira log de erro: o desbanimento vale e a resposta sai 200", async () => {
    const { service, timeline } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "roubou o loot", bannedBy: "actor" });
    mocked.unbanUser.mockResolvedValue({ ok: true, discordId: "400000000000000001" });
    mocked.addUserNote.mockRejectedValueOnce(new Error("nota caiu"));
    const logged = vi.spyOn(service["logger"], "error").mockImplementation(() => {});

    await expect(service.unban("u1", "actor")).resolves.toMatchObject({ ok: true, discordId: "400000000000000001" });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("nota"));
    expect(timeline.only("account.unbanned")).toBeDefined();
  });

  it("falha ao ler os cargos do banimento depois do desbanir não vira 500", async () => {
    const { service } = setup();
    mocked.getBanStatus.mockResolvedValue({ bannedAt: BANNED_AT, banReason: "roubou o loot", bannedBy: "actor" });
    mocked.unbanUser.mockResolvedValue({ ok: true, discordId: "400000000000000001" });
    mocked.listBanRolesOfEpisode.mockRejectedValueOnce(new Error("conexão caiu"));
    vi.spyOn(service["logger"], "error").mockImplementation(() => {});
    await expect(service.unban("u1", "actor")).resolves.toMatchObject({ ok: true, removedRoles: [] });
  });
});
});

describe("roleDetails (TASK-113, item 8)", () => {
  it("lista quem saiu e quem não saiu com o motivo, e o desfecho quando não terminou", () => {
    const partial: BanRoleRemovalView = { outcome: "in_progress", message: "segundo plano", roles: [removed("A", "1"), kept("B", "2", "Ainda não tentado")] };
    expect(roleDetails(partial)).toEqual([
      { name: "Cargos removidos", value: "A" },
      { name: "Cargos que não saíram", value: "B (Ainda não tentado)" },
      { name: "Discord", value: "segundo plano" },
    ]);
  });
});
