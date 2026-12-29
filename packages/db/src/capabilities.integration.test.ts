import { CAPABILITY_SETS } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  banUser,
  createDb,
  grantRole,
  grantRoleDetailed,
  isProtectedTarget,
  loadAccess,
  protectedUserIds,
  replaceCapabilities,
  revokeRole,
  revokeRoleDetailed,
  runGuildCleanup,
  runMigrations,
  schema,
  unbanUser,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";
import { eq } from "drizzle-orm";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de permissão por pessoa não podem ser pulados");

const NOW = new Date("2026-12-29T04:00:00.000Z");
const STAFF = [...CAPABILITY_SETS.staff].sort();
const CALLER = [...CAPABILITY_SETS.caller].sort();

/**
 * Permissões gravadas por pessoa (TASK-052.02, Postgres real): conceder e remover caller e staff, o conjunto
 * inteiro, a corrida de duas gravações, a hierarquia de banir e desbanir e a limpeza diária.
 */
describe.skipIf(!baseUrl)("permissões por pessoa (TASK-052.02, Postgres real)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9500000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_capabilities`;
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
    const created = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-4)}` });
    for (const role of roles) await grantRole(handle.db, created.id, role);
    return { ...created, discordId };
  }

  const capsOf = async (userId: string) => (await loadAccess(handle.db, userId)).capabilities.sort();

  it("conceder staff dá o conjunto inteiro; repetir não devolve o que o admin tirou", async () => {
    const pessoa = await user();
    expect(await grantRoleDetailed(handle.db, pessoa.id, "staff")).toMatchObject({ granted: true, capabilitiesAdded: STAFF });
    // Com a marca presente, repetir a concessão não devolve nada (o que o admin tirou não volta sozinho).
    expect(await grantRoleDetailed(handle.db, pessoa.id, "staff")).toEqual({ granted: false, capabilitiesAdded: [], capabilitiesRemoved: [] });
    // Ajustar tira a marca (TASK-052.03): a partir daí a concessão é de papel de novo e devolve o conjunto que falta.
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: STAFF.filter((c) => c !== "bans:manage") });
    expect(await grantRoleDetailed(handle.db, pessoa.id, "staff")).toMatchObject({ granted: true, capabilitiesAdded: ["bans:manage"] });
    expect(await grantRole(handle.db, pessoa.id, "staff")).toBe(false);
  });

  it("login (member) não espera trava de ninguém: sem transação nem trava para o papel base", async () => {
    const admin = await user(["admin"]);
    const novo = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "novo-login" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Outra transação segura a linha de um admin até o fim do teste: grant com trava ficaria preso aqui.
    const holder = handle.db.transaction(async (tx) => {
      await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, admin.id)).for("update");
      await held;
    });
    try {
      const result = await Promise.race([
        grantRoleDetailed(handle.db, novo.id, "member"), // login: sem quem concede
        new Promise<"preso">((resolve) => setTimeout(() => resolve("preso"), 2000)),
      ]);
      expect(result).toMatchObject({ granted: true });
    } finally {
      release();
      await holder;
    }
  });

  it("remover caller de quem também é staff não tira o que o staff ainda dá (AC9)", async () => {
    const pessoa = await user(["caller", "staff"]);
    expect(await capsOf(pessoa.id)).toEqual([...new Set([...CALLER, ...STAFF])].sort());
    const change = await revokeRoleDetailed(handle.db, pessoa.id, "caller");
    expect(change).toMatchObject({ result: "revoked", capabilitiesRemoved: ["events:run"] });
    expect(await capsOf(pessoa.id)).toEqual(STAFF);
    expect(await revokeRole(handle.db, pessoa.id, "staff")).toBe(true);
    expect(await capsOf(pessoa.id)).toEqual([]);
  });

  it("remover o último papel de conjunto tira todas as capacidades dele, e nada mais", async () => {
    const pessoa = await user(["member", "caller"]);
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: [...CALLER, "bans:manage"] });
    await revokeRole(handle.db, pessoa.id, "caller");
    expect(await capsOf(pessoa.id)).toEqual(["bans:manage"]);
  });

  it("gravação do conjunto: só o que entrou e saiu é devolvido; sem mudança, não grava nada", async () => {
    const admin = await user(["admin"]);
    const pessoa = await user();
    expect(await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: admin.id, capabilities: ["members:view", "wallets:view"] })).toEqual({
      ok: true,
      added: ["members:view", "wallets:view"],
      removed: [],
    });
    expect(await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: admin.id, capabilities: ["wallets:view", "members:view"] })).toEqual({
      ok: true,
      added: [],
      removed: [],
    });
    expect(await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: admin.id, capabilities: ["wallets:view"] })).toEqual({
      ok: true,
      added: [],
      removed: ["members:view"],
    });
  });

  it("quem não tem papel member não recebe capacidade; usuário inexistente é not_found", async () => {
    const admin = await user(["admin"]);
    const semMembro = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "sem-membro" });
    expect(await replaceCapabilities(handle.db, { userId: semMembro.id, actorId: admin.id, capabilities: ["members:view"] })).toEqual({ ok: false, reason: "not_member" });
    expect(await replaceCapabilities(handle.db, { userId: crypto.randomUUID(), actorId: admin.id, capabilities: ["members:view"] })).toEqual({ ok: false, reason: "not_found" });
  });

  it("duas gravações simultâneas nas capacidades da mesma pessoa nunca se misturam (AC6)", async () => {
    const admin = await user(["admin"]);
    const A = ["members:view", "members:edit", "bans:manage"];
    const B = ["wallets:view", "withdrawals:pay"];
    for (let round = 0; round < 5; round++) {
      const pessoa = await user();
      await Promise.all([
        replaceCapabilities(handle.db, { userId: pessoa.id, actorId: admin.id, capabilities: A }),
        replaceCapabilities(handle.db, { userId: pessoa.id, actorId: admin.id, capabilities: B }),
      ]);
      const final = await capsOf(pessoa.id);
      expect([[...A].sort(), [...B].sort()]).toContainEqual(final);
    }
  });

  it("loadAccess roda em uma consulta só (roda em toda requisição, PF7)", async () => {
    const pessoa = await user(["member", "staff"]);
    let chamadas = 0;
    const contado = {
      select: (...args: Parameters<typeof handle.db.select>) => {
        chamadas++;
        return handle.db.select(...args);
      },
      execute: (...args: Parameters<typeof handle.db.execute>) => {
        chamadas++;
        return handle.db.execute(...args);
      },
    } as never;
    const access = await loadAccess(contado, pessoa.id);
    expect(chamadas).toBe(1);
    expect(access.roles).toEqual(["member", "staff"]);
    expect(access.capabilities).toEqual(STAFF);
  });

  it("nome desconhecido no banco não concede nada, nem aparece como permissão", async () => {
    const pessoa = await user(["member"]);
    await handle.db.insert(schema.userCapabilities).values({ userId: pessoa.id, capability: "inventado:tudo" });
    const access = await loadAccess(handle.db, pessoa.id);
    expect(access.capabilities).toEqual(["inventado:tudo"]);
    expect(await isProtectedTarget(handle.db, pessoa.id)).toBe(false);
  });

  it("alvo protegido é admin ou tem capacidade fora do conjunto Caller (PF9)", async () => {
    const admin = await user(["admin"]);
    const caller = await user(["caller"]);
    const membro = await user();
    const comBan = await user();
    await replaceCapabilities(handle.db, { userId: comBan.id, actorId: admin.id, capabilities: ["bans:manage"] });
    const comCaller = await user(["caller"]);
    await replaceCapabilities(handle.db, { userId: comCaller.id, actorId: admin.id, capabilities: [...CALLER, "splits:paid-in-game"] });

    expect(await isProtectedTarget(handle.db, admin.id)).toBe(true);
    expect(await isProtectedTarget(handle.db, caller.id)).toBe(false);
    expect(await isProtectedTarget(handle.db, membro.id)).toBe(false);
    expect(await isProtectedTarget(handle.db, comBan.id)).toBe(true);
    expect(await isProtectedTarget(handle.db, comCaller.id)).toBe(false);
    const ids = [admin.id, caller.id, membro.id, comBan.id];
    expect([...(await protectedUserIds(handle.db, ids))].sort()).toEqual([admin.id, comBan.id].sort());
  });

  it("quem não é admin não bane alvo protegido; admin bane (PF9)", async () => {
    const admin = await user(["admin"]);
    const actor = await user();
    await replaceCapabilities(handle.db, { userId: actor.id, actorId: admin.id, capabilities: ["bans:manage"] });
    const protegido = await user();
    await replaceCapabilities(handle.db, { userId: protegido.id, actorId: admin.id, capabilities: ["members:edit"] });
    const comum = await user(["caller"]);

    expect(await banUser(handle.db, { userId: protegido.id, actorId: actor.id, reason: "teste" })).toEqual({ ok: false, reason: "protected_target" });
    expect((await banUser(handle.db, { userId: comum.id, actorId: actor.id, reason: "teste" })).ok).toBe(true);
    expect((await banUser(handle.db, { userId: protegido.id, actorId: admin.id, reason: "teste" })).ok).toBe(true);
  });

  it("desbanir segue a mesma hierarquia (AC13): quem não é admin não desbane protegido", async () => {
    const admin = await user(["admin"]);
    const actor = await user();
    await replaceCapabilities(handle.db, { userId: actor.id, actorId: admin.id, capabilities: ["bans:manage"] });
    const protegido = await user();
    await replaceCapabilities(handle.db, { userId: protegido.id, actorId: admin.id, capabilities: ["members:edit"] });
    expect((await banUser(handle.db, { userId: protegido.id, actorId: admin.id, reason: "teste" })).ok).toBe(true);

    expect(await unbanUser(handle.db, protegido.id, actor.id)).toEqual({ ok: false, reason: "protected_target" });
    expect((await unbanUser(handle.db, protegido.id, admin.id)).ok).toBe(true);
  });

  it("limpeza diária apaga as capacidades junto dos papéis, e voltar não as devolve (AC7)", async () => {
    // O disjuntor olha a guilda inteira: contas de testes anteriores saem da conta, como na limpeza.
    await handle.db.execute(sql`delete from users where id not in (select user_id from ledger_entries union select created_by from ledger_entries where created_by is not null)`);
    await handle.db.execute(sql`update users set left_guild_at = now() where left_guild_at is null`);
    const admin = await user(["admin"]);
    const ficou = await user();
    const saiu = await user(["member", "staff"]);
    await replaceCapabilities(handle.db, { userId: saiu.id, actorId: admin.id, capabilities: [...STAFF, "bans:manage"].filter((c, i, all) => all.indexOf(c) === i) });
    const presentes = [admin.discordId, ficou.discordId];
    const passada = await runGuildCleanup(handle.db, { presentDiscordIds: presentes, now: NOW });
    expect(passada).toMatchObject({ ok: true });
    const linha = (passada as { deactivated: { userId: string; capabilitiesRemoved: string[] }[] }).deactivated.find((d) => d.userId === saiu.id);
    expect(linha?.capabilitiesRemoved).toEqual([...new Set([...STAFF, "bans:manage"])].sort());
    expect(await capsOf(saiu.id)).toEqual([]);

    // Volta ao servidor: a marca de inatividade sai, e a pessoa entra só com `member`.
    await runGuildCleanup(handle.db, { presentDiscordIds: [...presentes, saiu.discordId], now: NOW });
    expect(await capsOf(saiu.id)).toEqual([]);
    expect((await handle.db.select().from(schema.userRoles).where(eq(schema.userRoles.userId, saiu.id))).length).toBe(0);
  });

  const marksOf = async (userId: string) => (await loadAccess(handle.db, userId)).roles.filter((r) => r === "caller" || r === "staff").sort();

  it("marca staff segue o conjunto: presente com o conjunto inteiro, e sai ao tirar qualquer caixa (TASK-052.03)", async () => {
    const pessoa = await user();
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: STAFF });
    expect(await marksOf(pessoa.id)).toEqual(["staff"]);
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: STAFF.filter((c) => c !== "withdrawals:pay") });
    expect(await marksOf(pessoa.id)).toEqual([]);
    expect(await capsOf(pessoa.id)).not.toContain("withdrawals:pay");
    expect((await loadAccess(handle.db, pessoa.id)).roles).toEqual(["member"]);
  });

  it("marca caller vale só com o par inteiro; com uma capacidade só ela não aparece (TASK-052.03)", async () => {
    const pessoa = await user();
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: ["events:run"] });
    expect(await marksOf(pessoa.id)).toEqual([]);
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: CALLER });
    expect(await marksOf(pessoa.id)).toEqual(["caller"]);
  });

  it("marca é só exibição: a concessão repetida no login não devolve nada, e não mexe no conjunto ajustado (TASK-052.03)", async () => {
    const pessoa = await user();
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: [...STAFF, "events:run"] });
    // Com events:run a mais, o par do caller também fica inteiro: as duas marcas, e nenhuma muda o conjunto.
    expect(await marksOf(pessoa.id)).toEqual(["caller", "staff"]);
    expect(await grantRoleDetailed(handle.db, pessoa.id, "staff")).toEqual({ granted: false, capabilitiesAdded: [], capabilitiesRemoved: [] });
    expect(await capsOf(pessoa.id)).toContain("events:run");
  });

  it("PUT nunca mexe no papel admin: admin continua admin com o conjunto gravado (TASK-052.03)", async () => {
    const pessoa = await user(["member", "admin"]);
    await replaceCapabilities(handle.db, { userId: pessoa.id, actorId: pessoa.id, capabilities: STAFF });
    expect((await loadAccess(handle.db, pessoa.id)).roles).toEqual(["member", "staff", "admin"]);
  });
});
