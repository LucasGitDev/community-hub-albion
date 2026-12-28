import "reflect-metadata";
import { createDb, banUser, getBanStatus, listBanRolesOfEpisode, listCurrentBanRoles, grantRole, runMigrations, unbanUser, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { BanRoleRemovalView } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SKIP_HIERARCHY, SKIP_INTEGRATION, SKIP_OWNER, type MemberRolesSnapshot } from "../domain/ban-role-removal.js";
import type { DiscordGuildGateway } from "../bot/discord-guild.gateway.js";
import { BanRoleRemovalService, type BanRoleTarget } from "./ban-role-removal.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de remoção de cargos não podem ser pulados");

/**
 * Remoção de cargos no banimento (TASK-113, BL1), com Postgres real e um Discord falso. O falso tem estado: o
 * que o bot tira some da lista de cargos, como no Discord de verdade, então "nova tentativa" é testada de fato.
 */
describe.skipIf(!baseUrl)("remoção de cargos do banimento (TASK-113)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9400000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_ban_role_removal`;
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

  /** Discord falso com estado: cargos do membro, bot, dono e o que cada chamada deve fazer. */
  function fakeDiscord(initial: Partial<MemberRolesSnapshot> & { readError?: unknown } = {}) {
    const state = {
      snapshot: {
        isOwner: false,
        botCanManageRoles: true,
        botTopPosition: 10,
        roles: [
          { id: "r-membro", name: "Membro", position: 3, managed: false },
          { id: "r-diretoria", name: "Diretoria", position: 9, managed: false },
          { id: "r-boost", name: "Impulsionador", position: 1, managed: true },
        ],
        ...initial,
      } as MemberRolesSnapshot,
      readError: initial.readError as unknown,
      removeCalls: [] as { roleId: string; reason: string }[],
      /** roleId → erro a lançar ao tentar tirar. */
      failRemove: new Map<string, unknown>(),
      /** roleId → promessa que nunca resolve (queda no meio). */
      hangRemove: new Set<string>(),
      removeDelayMs: 0,
      /** Chamado depois de cada remoção que deu certo. */
      afterRemove: null as null | ((roleId: string) => Promise<void> | void),
    };
    const gateway: DiscordGuildGateway = {
      setNickname: vi.fn(async () => {}),
      addRole: vi.fn(async () => {}),
      async removeRole(_discordId, roleId, reason) {
        state.removeCalls.push({ roleId, reason });
        if (state.hangRemove.has(roleId)) return new Promise<void>(() => {});
        if (state.removeDelayMs) await new Promise((r) => setTimeout(r, state.removeDelayMs));
        if (state.failRemove.has(roleId)) throw state.failRemove.get(roleId);
        state.snapshot = { ...state.snapshot, roles: state.snapshot.roles.filter((r) => r.id !== roleId) };
        await state.afterRemove?.(roleId);
      },
      async readMemberRoles() {
        if (state.readError) throw state.readError;
        return state.snapshot;
      },
    };
    return { gateway, state };
  }

  async function user(roles: ("member" | "staff" | "admin")[] = ["member"]) {
    const discordId = nextDiscordId();
    const created = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `b${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, created.id, role);
    return { id: created.id, discordId };
  }

  /** Banimento real no banco, para o serviço trabalhar sobre um `banned_at` de verdade. */
  async function banned(reason = "roubou o loot do split") {
    const actor = await user(["admin"]);
    const alvo = await user();
    const result = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason });
    if (!result.ok) throw new Error(`setup: ${result.reason}`);
    const target: BanRoleTarget = { userId: alvo.id, discordId: alvo.discordId, bannedAt: result.bannedAt, reason };
    return { target, actor, alvo };
  }

  const service = (gateway: DiscordGuildGateway | null, budgetMs = 5_000) => new BanRoleRemovalService(handle, gateway, budgetMs);
  const rowsOf = (target: BanRoleTarget) => listBanRolesOfEpisode(handle.db, { userId: target.userId, bannedAt: target.bannedAt });
  const byName = (view: BanRoleRemovalView, name: string) => view.roles.find((r) => r.name === name);

  it("tira todos os cargos que o bot alcança, do mais alto para o mais baixo, e guarda o estado de cada um", async () => {
    const { target } = await banned("roubou o loot do split");
    const discord = fakeDiscord();
    const { view } = service(discord.gateway).run(target, () => {});
    const result = await view;

    expect(result.outcome).toBe("completed");
    expect(discord.state.removeCalls.map((c) => c.roleId)).toEqual(["r-diretoria", "r-membro"]);
    expect(discord.state.removeCalls[0]!.reason).toBe("Banido no painel: roubou o loot do split");
    expect(byName(result, "Diretoria")).toMatchObject({ status: "removed", reason: null });
    expect(byName(result, "Membro")).toMatchObject({ status: "removed", reason: null });
    expect(byName(result, "Impulsionador")).toMatchObject({ status: "not_removed", reason: SKIP_INTEGRATION });
    // O banco tem o mesmo retrato: o que a tela lê depois é o que o bot fez.
    const rows = await rowsOf(target);
    expect(rows.map((r) => [r.roleName, r.status])).toEqual([
      ["Diretoria", "removed"],
      ["Impulsionador", "not_removed"],
      ["Membro", "removed"],
    ]);
  });

  it("cargo que o Discord recusa com 50013 não derruba os outros: o motivo aparece e os demais saem", async () => {
    const { target } = await banned();
    const discord = fakeDiscord();
    discord.state.failRemove.set("r-membro", Object.assign(new Error("Missing Permissions"), { code: 50013 }));
    const result = await service(discord.gateway).run(target, () => {}).view;

    expect(result.outcome).toBe("completed");
    expect(byName(result, "Diretoria")?.status).toBe("removed");
    const membro = byName(result, "Membro");
    expect(membro).toMatchObject({ status: "not_removed" });
    expect(membro!.reason).toContain("permissão");
  });

  it("dono do servidor: nenhuma chamada de remoção, e cada cargo fica com o motivo do dono", async () => {
    const { target } = await banned();
    const discord = fakeDiscord({ isOwner: true });
    const result = await service(discord.gateway).run(target, () => {}).view;

    expect(discord.state.removeCalls).toEqual([]);
    expect(result.roles.every((r) => r.status === "not_removed")).toBe(true);
    expect(byName(result, "Membro")?.reason).toBe(SKIP_OWNER);
  });

  it("cargo igual ou acima do bot não é tentado e aparece com o motivo da hierarquia", async () => {
    const { target } = await banned();
    const discord = fakeDiscord({ botTopPosition: 9 });
    const result = await service(discord.gateway).run(target, () => {}).view;
    expect(byName(result, "Diretoria")).toMatchObject({ status: "not_removed", reason: SKIP_HIERARCHY });
    expect(discord.state.removeCalls.map((c) => c.roleId)).toEqual(["r-membro"]);
  });

  it("fora do servidor (10007) na leitura: desfecho próprio, nada guardado e o banimento segue", async () => {
    const { target } = await banned();
    const discord = fakeDiscord({ readError: Object.assign(new Error("Unknown Member"), { code: 10007 }) });
    const result = await service(discord.gateway).run(target, () => {}).view;
    expect(result).toMatchObject({ outcome: "not_in_guild", roles: [] });
    expect(await rowsOf(target)).toEqual([]);
    expect((await getBanStatus(handle.db, target.userId))?.banReason).toBe("roubou o loot do split");
  });

  it("Discord indisponível na leitura: desfecho próprio, nada tirado, banimento intacto", async () => {
    const { target } = await banned();
    const discord = fakeDiscord({ readError: new Error("ECONNRESET") });
    const result = await service(discord.gateway).run(target, () => {}).view;
    expect(result).toMatchObject({ outcome: "discord_unavailable", roles: [] });
    expect(discord.state.removeCalls).toEqual([]);
    expect(await getBanStatus(handle.db, target.userId)).not.toBeNull();
  });

  it("bot desligado: desfecho bot_off, sem linha alguma", async () => {
    const { target } = await banned();
    const result = await service(null).run(target, () => {}).view;
    expect(result).toMatchObject({ outcome: "bot_off", roles: [] });
    expect(await rowsOf(target)).toEqual([]);
  });

  it("queda no meio: o cargo que ficou pendente aparece como não tentado, e a nova tentativa termina sem apagar o que já saiu", async () => {
    const { target } = await banned();
    const first = fakeDiscord();
    // O processo cai com "Membro" pendurado: a Diretoria já saiu e foi gravada como removida.
    first.state.hangRemove.add("r-membro");
    const interrupted = service(first.gateway, 50).run(target, () => {}).view;
    const view = await interrupted;
    expect(view.outcome).toBe("in_progress");
    expect(byName(view, "Diretoria")?.status).toBe("removed");
    expect(byName(view, "Membro")).toMatchObject({ status: "not_removed", reason: "Ainda não tentado" });

    // Outro processo, mesmo banco, mesmo Discord, sem a falha: a nova tentativa termina o trabalho.
    const second = fakeDiscord();
    second.state.snapshot = { ...second.state.snapshot, roles: [{ id: "r-membro", name: "Membro", position: 3, managed: false }, { id: "r-boost", name: "Impulsionador", position: 1, managed: true }] };
    const retried = await service(second.gateway).run(target, () => {}).view;
    expect(retried.outcome).toBe("completed");
    expect(second.state.removeCalls.map((c) => c.roleId)).toEqual(["r-membro"]);
    const rows = await rowsOf(target);
    expect(rows.find((r) => r.roleName === "Diretoria")).toMatchObject({ status: "removed" });
    expect(rows.find((r) => r.roleName === "Membro")).toMatchObject({ status: "removed" });
  });

  it("nova tentativa depois de uma falha do Discord: o cargo que falhou sai na segunda passada", async () => {
    const { target } = await banned();
    const discord = fakeDiscord();
    discord.state.failRemove.set("r-membro", Object.assign(new Error("boom"), { code: 50013 }));
    expect(byName(await service(discord.gateway).run(target, () => {}).view, "Membro")?.status).toBe("not_removed");

    discord.state.failRemove.clear();
    const again = await service(discord.gateway).run(target, () => {}).view;
    expect(byName(again, "Membro")?.status).toBe("removed");
    expect(byName(again, "Diretoria")?.status).toBe("removed");
  });

  it("dois cliques juntos: uma passada só, a mesma resposta, cada remoção chamada uma vez", async () => {
    const { target } = await banned();
    const discord = fakeDiscord();
    discord.state.removeDelayMs = 20;
    const svc = service(discord.gateway);
    const a = svc.run(target, () => {});
    const b = svc.run(target, () => {});
    expect(b).toBe(a);
    const [va, vb] = await Promise.all([a.view, b.view]);
    expect(vb).toEqual(va);
    expect(discord.state.removeCalls.map((c) => c.roleId).sort()).toEqual(["r-diretoria", "r-membro"]);
  });

  it("lentidão: a resposta sai no prazo como em andamento, a passada segue e a publicação roda uma vez no fim", async () => {
    const { target } = await banned();
    const discord = fakeDiscord();
    discord.state.removeDelayMs = 120;
    const onDone = vi.fn();
    const run = service(discord.gateway, 40).run(target, onDone);
    const early = await run.view;
    expect(early.outcome).toBe("in_progress");
    expect(early.message).toContain("segundo plano");
    expect(onDone).not.toHaveBeenCalled();

    const finished = await run.done;
    expect(finished.outcome).toBe("completed");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]![0]).toEqual(finished);
  });

  it("desbanido no meio da passada: para de tirar cargo e registra o motivo no que sobrou", async () => {
    const { target, alvo } = await banned();
    const discord = fakeDiscord();
    discord.state.afterRemove = async () => {
      await unbanUser(handle.db, alvo.id);
    };
    const result = await service(discord.gateway).run(target, () => {}).view;
    expect(discord.state.removeCalls).toHaveLength(1);
    expect(byName(result, "Diretoria")?.status).toBe("removed");
    expect(byName(result, "Membro")).toMatchObject({ status: "not_removed", reason: "Desbanido antes da remoção terminar." });
  });

  it("banir de novo não reaproveita a passada que ainda roda do banimento anterior", async () => {
    const actor = await user(["admin"]);
    const alvo = await user();
    const first = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "primeiro banimento" });
    if (!first.ok) throw new Error("setup");
    const firstTarget: BanRoleTarget = { userId: alvo.id, discordId: alvo.discordId, bannedAt: first.bannedAt, reason: "primeiro banimento" };
    const hung = fakeDiscord();
    hung.state.hangRemove.add("r-membro");
    const svc = service(hung.gateway, 30);
    await svc.run(firstTarget, () => {}).view;

    await unbanUser(handle.db, alvo.id);
    const second = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "segundo banimento" });
    if (!second.ok) throw new Error("setup");
    const secondTarget: BanRoleTarget = { ...firstTarget, bannedAt: second.bannedAt, reason: "segundo banimento" };
    // Passada nova, com o Discord que responde: a chave é (usuário, banned_at), então ela não pega a travada.
    const fresh = fakeDiscord();
    const result = await service(fresh.gateway).run(secondTarget, () => {}).view;
    expect(result.outcome).toBe("completed");
    expect(fresh.state.removeCalls.map((c) => c.roleId).sort()).toEqual(["r-diretoria", "r-membro"]);
    // O vigente só mostra o banimento atual; o anterior fica no histórico com o Membro ainda pendente.
    const current = (await listCurrentBanRoles(handle.db, [alvo.id])).get(alvo.id) ?? [];
    expect(current.find((r) => r.roleName === "Membro")?.status).toBe("removed");
    expect(current.find((r) => r.roleName === "Diretoria")?.status).toBe("removed");
    expect(current.find((r) => r.roleName === "Impulsionador")).toMatchObject({ status: "not_removed", reason: SKIP_INTEGRATION });
    const previous = await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt: firstTarget.bannedAt });
    expect(previous.find((r) => r.roleName === "Membro")).toMatchObject({ status: "not_removed", reason: "Ainda não tentado" });
  });
});
