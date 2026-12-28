import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  banUser,
  createDb,
  grantRole,
  isBanTargetProtected,
  listBanRolesOfEpisode,
  listCurrentBanRoles,
  markBanRoleNotRemoved,
  markBanRoleRemoved,
  markBanRolesGone,
  recordBanRoles,
  runMigrations,
  schema,
  unbanUser,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de cargos do banimento não podem ser pulados");

/**
 * Cargos guardados no banimento (TASK-113, BL1, Postgres real). O que importa aqui é o que nenhuma escrita
 * consegue desfazer: cargo removido nunca volta a pendente, e cargos de um banimento anterior não aparecem
 * como se fossem do atual.
 */
describe.skipIf(!baseUrl)("cargos do banimento no banco (TASK-113)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9300000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_ban_roles`;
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

  async function user(roles: ("member" | "caller" | "staff" | "admin")[] = ["member"]) {
    const discordId = nextDiscordId();
    const created = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `r${discordId.slice(-3)}` });
    for (const role of roles) await grantRole(handle.db, created.id, role);
    return { ...created, discordId };
  }

  const ROLES = [
    { roleId: "111111111111111111", roleName: "Membro" },
    { roleId: "222222222222222222", roleName: "Impulsionador" },
  ];

  it("guardar é no-op para quem já está guardado e começa como não removido, ainda não tentado", async () => {
    const alvo = await user();
    const bannedAt = new Date("2026-12-28T12:00:00Z");
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    const rows = await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt });
    expect(rows.map((r) => [r.roleName, r.status, r.reason])).toEqual([
      ["Impulsionador", "not_removed", "Ainda não tentado"],
      ["Membro", "not_removed", "Ainda não tentado"],
    ]);
  });

  it("removido é terminal: uma escrita de não removido ou de nova guarda não o desfaz", async () => {
    const alvo = await user();
    const bannedAt = new Date("2026-12-28T12:05:00Z");
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    await markBanRoleRemoved(handle.db, { userId: alvo.id, bannedAt, roleId: ROLES[0]!.roleId });
    await markBanRoleNotRemoved(handle.db, { userId: alvo.id, bannedAt, roleId: ROLES[0]!.roleId, reason: "falha de rede" });
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    const [membro] = (await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt })).filter((r) => r.roleName === "Membro");
    expect(membro).toMatchObject({ status: "removed", reason: null });
  });

  it("não removido guarda o motivo; uma nova tentativa que sai troca o motivo por removido", async () => {
    const alvo = await user();
    const bannedAt = new Date("2026-12-28T12:10:00Z");
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    await markBanRoleNotRemoved(handle.db, { userId: alvo.id, bannedAt, roleId: ROLES[1]!.roleId, reason: "cargo de integração" });
    let rows = await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt });
    expect(rows.find((r) => r.roleName === "Impulsionador")).toMatchObject({ status: "not_removed", reason: "cargo de integração" });
    await markBanRoleRemoved(handle.db, { userId: alvo.id, bannedAt, roleId: ROLES[1]!.roleId });
    rows = await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt });
    expect(rows.find((r) => r.roleName === "Impulsionador")).toMatchObject({ status: "removed", reason: null });
  });

  it("marcar como sumido só mexe em não removido que o Discord já não mostra; removido fica como está", async () => {
    const alvo = await user();
    const bannedAt = new Date("2026-12-28T12:15:00Z");
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt, roles: ROLES });
    await markBanRoleRemoved(handle.db, { userId: alvo.id, bannedAt, roleId: ROLES[0]!.roleId });
    // Nenhum dos dois aparece mais no Discord: o pendente vira removido; o já removido continua removido.
    await markBanRolesGone(handle.db, { userId: alvo.id, bannedAt, presentRoleIds: [] });
    const rows = await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt });
    expect(rows.every((r) => r.status === "removed")).toBe(true);
  });

  it("o banco recusa estado inconsistente: removido com motivo ou não removido sem motivo", async () => {
    const alvo = await user();
    const bannedAt = new Date("2026-12-28T12:20:00Z");
    await expect(
      handle.db.insert(schema.banRoles).values({ userId: alvo.id, bannedAt, roleId: "333333333333333333", roleName: "X", status: "removed", reason: "nada a ver" }),
    ).rejects.toThrow();
    await expect(
      handle.db.insert(schema.banRoles).values({ userId: alvo.id, bannedAt, roleId: "444444444444444444", roleName: "Y", status: "not_removed", reason: "   " }),
    ).rejects.toThrow();
  });

  it("banimento novo não mistura cargos do anterior: a lista vigente só traz os do banimento atual", async () => {
    const actor = await user(["admin"]);
    const alvo = await user();
    const first = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "primeiro banimento" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt: first.bannedAt, roles: [ROLES[0]!] });
    expect((await listCurrentBanRoles(handle.db, [alvo.id])).get(alvo.id)).toHaveLength(1);

    await unbanUser(handle.db, alvo.id);
    expect((await listCurrentBanRoles(handle.db, [alvo.id])).get(alvo.id) ?? []).toEqual([]);

    const second = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "segundo banimento" });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.bannedAt.getTime()).toBeGreaterThan(first.bannedAt.getTime());
    await recordBanRoles(handle.db, { userId: alvo.id, bannedAt: second.bannedAt, roles: [ROLES[1]!] });
    const current = (await listCurrentBanRoles(handle.db, [alvo.id])).get(alvo.id) ?? [];
    expect(current.map((r) => r.roleName)).toEqual(["Impulsionador"]);
    // O histórico do primeiro banimento continua no banco, só não aparece como vigente.
    expect(await listBanRolesOfEpisode(handle.db, { userId: alvo.id, bannedAt: first.bannedAt })).toHaveLength(1);
  });

  it("banUser devolve o instante gravado em banned_at, que é a chave dos cargos", async () => {
    const actor = await user(["admin"]);
    const alvo = await user();
    const result = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "motivo do teste" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [row] = await handle.db.select({ bannedAt: schema.users.bannedAt }).from(schema.users).where(eq(schema.users.id, alvo.id));
    expect(row!.bannedAt!.getTime()).toBe(result.bannedAt.getTime());
  });

  it("staff não mexe em staff nem admin; admin mexe em todos; membro comum nunca é protegido", async () => {
    const staff = await user(["staff"]);
    const admin = await user(["admin"]);
    const membro = await user();
    const outroStaff = await user(["staff"]);
    expect(await isBanTargetProtected(handle.db, staff.id, membro.id)).toBe(false);
    expect(await isBanTargetProtected(handle.db, staff.id, outroStaff.id)).toBe(true);
    expect(await isBanTargetProtected(handle.db, staff.id, admin.id)).toBe(true);
    expect(await isBanTargetProtected(handle.db, admin.id, outroStaff.id)).toBe(false);
    expect(await isBanTargetProtected(handle.db, admin.id, admin.id)).toBe(false);
  });
});
