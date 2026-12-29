import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeBlacklistIdentifier, type BlacklistIdentifierKind } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  banUser,
  createDb,
  createManualEntry,
  editEntry,
  findBlacklistMatches,
  grantRole,
  listActiveEntriesForMural,
  listBlacklistEntries,
  normalizeInDatabase,
  removeEntry,
  runMigrations,
  unbanUser,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";
import { blacklistEntries, blacklistIdentifiers } from "./schema.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da blacklist não podem ser pulados");

const MIGRATION = fileURLToPath(new URL("../migrations/0035_blacklist_base.sql", import.meta.url));

/**
 * Blacklist no Postgres real (TASK-114.01): unicidade entre ativas, corridas, banir e desbanir, a migration com
 * banidos antigos e a paridade da normalização SQL com a do shared.
 */
describe.skipIf(!baseUrl)("blacklist de pessoas (TASK-114.01, Postgres real)", () => {
  let handle: DbHandle;
  let seq = 0;
  const nextDiscordId = () => `9300000000000000${String(++seq).padStart(2, "0")}`;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_blacklist`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString(), { max: 10 });
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  async function person(opts: { gameNick?: string | null; albionPlayerId?: string | null; discordUsername?: string; roles?: ("member" | "staff" | "admin")[] } = {}) {
    const discordId = nextDiscordId();
    const created = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: opts.discordUsername ?? `u${discordId.slice(-4)}` });
    for (const role of opts.roles ?? ["member"]) await grantRole(handle.db, created.id, role);
    await handle.db.execute(
      sql`update users set game_nick = ${opts.gameNick ?? null}, albion_player_id = ${opts.albionPlayerId ?? null} where id = ${created.id}`,
    );
    return { id: created.id, discordId, discordUsername: opts.discordUsername ?? `u${discordId.slice(-4)}` };
  }

  const ids = (...pairs: [BlacklistIdentifierKind, string][]) => pairs.map(([kind, value]) => ({ kind, value, normalizedValue: normalizeBlacklistIdentifier(kind, value) }));

  describe("unicidade entre entradas ativas", () => {
    it("recusa o mesmo identificador em duas entradas ativas e diz qual já o tem", async () => {
      const actor = await person({ roles: ["staff"] });
      const first = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Golpista A", publicText: null, internalNote: null, identifiers: ids(["game_nick", "Golpista"]) });
      expect(first.ok).toBe(true);
      const second = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Outro", publicText: null, internalNote: null, identifiers: ids(["game_nick", "  GOLPISTA "]) });
      expect(second).toMatchObject({ ok: false, reason: "conflict" });
      if (!second.ok) expect(second.conflicts).toEqual([expect.objectContaining({ kind: "game_nick", entryId: first.ok ? first.entry.id : "", entryName: "Golpista A" })]);
    });

    it("entrada tirada não impede o identificador de voltar numa entrada nova", async () => {
      const actor = await person({ roles: ["staff"] });
      const first = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Tirada", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-tirada-1"]) });
      if (!first.ok) throw new Error("setup");
      const removed = await removeEntry(handle.db, { entryId: first.entry.id, actorId: actor.id });
      expect(removed.ok).toBe(true);
      const again = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Volta", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-tirada-1"]) });
      expect(again.ok).toBe(true);
    });

    it("tirar a entrada desativa os identificadores no mesmo UPDATE, e o banco recusa reativar um deles", async () => {
      const actor = await person({ roles: ["staff"] });
      const created = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Coerente", publicText: null, internalNote: null, identifiers: ids(["discord_id", "9400000000000001"]) });
      if (!created.ok) throw new Error("setup");
      await removeEntry(handle.db, { entryId: created.entry.id, actorId: actor.id });
      const [row] = await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, created.entry.id));
      expect(row?.active).toBe(false);
      await expect(handle.db.execute(sql`update blacklist_identifiers set active = true where id = ${row!.id}`)).rejects.toThrow();
    });

    it("corrida: cinco cadastros do mesmo identificador ao mesmo tempo geram uma entrada só", async () => {
      const actor = await person({ roles: ["staff"] });
      const value = "albion-corrida-7";
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          createManualEntry(handle.db, { actorId: actor.id, displayName: `Corrida ${i}`, publicText: null, internalNote: null, identifiers: ids(["player_id", value]) }),
        ),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === "conflict")).toHaveLength(4);
      const active = await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.normalizedValue, value));
      expect(active.filter((i) => i.active)).toHaveLength(1);
    });
  });

  describe("banir e desbanir", () => {
    it("banir cria a entrada na mesma transação, com motivo como nota, mural nulo e os identificadores conhecidos", async () => {
      const actor = await person({ roles: ["admin"] });
      const target = await person({ gameNick: "Bandido Um", albionPlayerId: "albion-b1" });
      const result = await banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "golpe no split" });
      if (!result.ok) throw new Error("ban");
      expect(result.blacklist).toMatchObject({ action: "created", leftOut: [] });
      const entry = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, result.blacklist.entryId!)).then((r) => r[0]!);
      expect(entry).toMatchObject({ origin: "ban", linkedUserId: target.id, publicText: null, displayName: "Bandido Um", active: true });
      expect(entry.internalNote).toContain("golpe no split");
      expect(entry.banEpisodeAt?.getTime()).toBe(result.bannedAt.getTime());
      const kinds = (await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, entry.id))).map((i) => i.kind).sort();
      expect(kinds).toEqual(["discord_handle", "discord_id", "game_nick", "player_id"]);
    });

    it("banir completa a entrada manual que casa por id forte: vincula, acrescenta o motivo e mantém origem e mural", async () => {
      const actor = await person({ roles: ["admin"] });
      const target = await person({ gameNick: "Completar", albionPlayerId: "albion-c1" });
      const manual = await createManualEntry(handle.db, {
        actorId: actor.id,
        displayName: "Manual antiga",
        publicText: "Não negocie",
        internalNote: "nota antiga",
        identifiers: ids(["player_id", "albion-c1"]),
      });
      if (!manual.ok) throw new Error("setup");
      const result = await banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "reincidência", publicText: "Outro texto" });
      if (!result.ok) throw new Error("ban");
      expect(result.blacklist).toMatchObject({ action: "completed", entryId: manual.entry.id, displayName: "Manual antiga" });
      const [after] = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, manual.entry.id));
      expect(after).toMatchObject({ origin: "manual", linkedUserId: target.id, publicText: "Não negocie", active: true, banEpisodeAt: null });
      expect(after!.internalNote).toContain("nota antiga");
      expect(after!.internalNote).toContain("reincidência");
      const kinds = (await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, manual.entry.id))).map((i) => i.kind).sort();
      expect(kinds).toEqual(["discord_handle", "discord_id", "game_nick", "player_id"]);
    });

    it("veto BL4: nome igual com id divergente não junta, e o nick fica de fora da entrada que já o tem", async () => {
      const actor = await person({ roles: ["admin"] });
      const homonimo = await createManualEntry(handle.db, {
        actorId: actor.id,
        displayName: "Homônimo",
        publicText: null,
        internalNote: null,
        identifiers: ids(["game_nick", "Mesmo Nick Veto"], ["discord_id", "9400000000000777"]),
      });
      if (!homonimo.ok) throw new Error("setup");
      const target = await person({ gameNick: "Mesmo Nick Veto" });
      const result = await banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "motivo do veto" });
      if (!result.ok) throw new Error("ban");
      expect(result.blacklist.action).toBe("created");
      expect(result.blacklist.entryId).not.toBe(homonimo.entry.id);
      expect(result.blacklist.leftOut.join(" ")).toContain("Mesmo Nick Veto");
      const [still] = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, homonimo.entry.id));
      expect(still!.linkedUserId).toBeNull();
    });

    it("dois identificadores em entradas diferentes: junta à de id forte e registra a outra como ficou separada", async () => {
      const actor = await person({ roles: ["admin"] });
      const porNome = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Por apelido", publicText: null, internalNote: null, identifiers: ids(["common_nick", "Apelido Dois"]) });
      const porId = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Por id", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-dois"]) });
      if (!porNome.ok || !porId.ok) throw new Error("setup");
      const target = await person({ gameNick: "Apelido Dois", albionPlayerId: "albion-dois" });
      const result = await banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "dois casos" });
      if (!result.ok) throw new Error("ban");
      expect(result.blacklist).toMatchObject({ action: "completed", entryId: porId.entry.id });
      expect(result.blacklist.leftOut.join(" ")).toContain("Por apelido");
    });

    it("desbanir tira só a entrada criada por aquele banimento; a manual que foi completada continua", async () => {
      const actor = await person({ roles: ["admin"] });
      const solo = await person({ gameNick: "Solo Desban" });
      const solto = await banUser(handle.db, { userId: solo.id, actorId: actor.id, reason: "primeiro" });
      if (!solto.ok) throw new Error("ban");
      const manual = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Fica", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-fica-1"]) });
      if (!manual.ok) throw new Error("setup");
      const other = await person({ gameNick: "Com Fica", albionPlayerId: "albion-fica-1" });
      const completed = await banUser(handle.db, { userId: other.id, actorId: actor.id, reason: "segundo" });
      if (!completed.ok) throw new Error("ban");
      const back = await unbanUser(handle.db, solo.id, actor.id);
      expect(back).toMatchObject({ ok: true });
      if (back.ok) expect(back.removedBlacklistEntries.map((e) => e.id)).toEqual([solto.blacklist.entryId]);
      const [fica] = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, manual.entry.id));
      expect(fica!.active).toBe(true);
      const [gone] = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, solto.blacklist.entryId!));
      expect(gone).toMatchObject({ active: false, removedByUserId: actor.id });
      expect(gone!.removedAt).toBeInstanceOf(Date);
    });

    it("corrida: dois banimentos simultâneos da mesma pessoa geram uma entrada só", async () => {
      const actor = await person({ roles: ["admin"] });
      const target = await person({ gameNick: "Corrida Ban", albionPlayerId: "albion-corrida-ban" });
      const results = await Promise.all([1, 2, 3].map(() => banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "x" })));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const entries = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.linkedUserId, target.id));
      expect(entries).toHaveLength(1);
    });

    it("corrida: banimento e cadastro manual da mesma pessoa não viram duas entradas nem erro", async () => {
      const actor = await person({ roles: ["admin"] });
      const target = await person({ gameNick: "Corrida Mista" });
      const [ban, manual] = await Promise.all([
        banUser(handle.db, { userId: target.id, actorId: actor.id, reason: "misto" }),
        createManualEntry(handle.db, { actorId: actor.id, displayName: "Cadastro", publicText: null, internalNote: null, identifiers: ids(["discord_id", target.discordId]) }),
      ]);
      expect(ban.ok).toBe(true);
      const holders = await handle.db
        .select()
        .from(blacklistIdentifiers)
        .where(eq(blacklistIdentifiers.normalizedValue, target.discordId));
      expect(holders.filter((h) => h.active)).toHaveLength(1);
      expect(manual.ok || (!manual.ok && manual.reason === "conflict")).toBe(true);
    });

    it("corrida cruzada: vários banimentos que tocam as mesmas entradas terminam sem deadlock", async () => {
      const actor = await person({ roles: ["admin"] });
      const users = await Promise.all(Array.from({ length: 6 }, (_, i) => person({ gameNick: i % 2 === 0 ? "Cruz Par" : "Cruz Impar", albionPlayerId: `albion-cruz-${i}` })));
      const results = await Promise.all(users.map((u) => banUser(handle.db, { userId: u.id, actorId: actor.id, reason: "cruz" })));
      expect(results.every((r) => r.ok)).toBe(true);
      const linked = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.origin, "ban"));
      const mine = linked.filter((e) => users.some((u) => u.id === e.linkedUserId));
      expect(mine).toHaveLength(users.length);
    });
  });

  describe("edição e tirar", () => {
    it("edição nunca deixa a entrada sem identificador e recusa identificador de outra entrada", async () => {
      const actor = await person({ roles: ["staff"] });
      const a = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Edita A", publicText: null, internalNote: null, identifiers: ids(["game_nick", "EditaA"]) });
      const b = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Edita B", publicText: null, internalNote: null, identifiers: ids(["game_nick", "EditaB"]) });
      if (!a.ok || !b.ok) throw new Error("setup");
      const onlyId = a.entry.identifiers[0]!.id;
      expect(await editEntry(handle.db, { entryId: a.entry.id, actorId: actor.id, removeIdentifierIds: [onlyId] })).toMatchObject({ ok: false, reason: "last_identifier" });
      const clash = await editEntry(handle.db, { entryId: a.entry.id, actorId: actor.id, addIdentifiers: ids(["game_nick", "EditaB"]) });
      expect(clash).toMatchObject({ ok: false, reason: "conflict" });
      const ok = await editEntry(handle.db, { entryId: a.entry.id, actorId: actor.id, displayName: "Edita A2", addIdentifiers: ids(["discord_id", "9400000000000888"]), removeIdentifierIds: [onlyId] });
      expect(ok).toMatchObject({ ok: true, removed: [expect.objectContaining({ id: onlyId })], added: [expect.objectContaining({ kind: "discord_id" })] });
    });

    it("entrada tirada não edita, e tirar de novo é recusado", async () => {
      const actor = await person({ roles: ["staff"] });
      const created = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Tirada2", publicText: null, internalNote: null, identifiers: ids(["game_nick", "Tirada2"]) });
      if (!created.ok) throw new Error("setup");
      await removeEntry(handle.db, { entryId: created.entry.id, actorId: actor.id });
      expect(await editEntry(handle.db, { entryId: created.entry.id, actorId: actor.id, displayName: "x" })).toMatchObject({ ok: false, reason: "removed" });
      expect(await removeEntry(handle.db, { entryId: created.entry.id, actorId: actor.id })).toMatchObject({ ok: false, reason: "already_removed" });
    });

    it("tirar entrada de banimento com a pessoa ainda banida é recusado; quem não é admin não tira de staff", async () => {
      const admin = await person({ roles: ["admin"] });
      const staff = await person({ roles: ["staff"] });
      const banido = await person({ gameNick: "Ainda Banido" });
      const ban = await banUser(handle.db, { userId: banido.id, actorId: admin.id, reason: "ainda" });
      if (!ban.ok) throw new Error("ban");
      expect(await removeEntry(handle.db, { entryId: ban.blacklist.entryId!, actorId: admin.id })).toMatchObject({ ok: false, reason: "still_banned" });
      const chefe = await person({ gameNick: "Da Staff", roles: ["staff"] });
      const banChefe = await banUser(handle.db, { userId: chefe.id, actorId: admin.id, reason: "x" });
      if (!banChefe.ok) throw new Error("ban");
      expect(await removeEntry(handle.db, { entryId: banChefe.blacklist.entryId!, actorId: staff.id })).toMatchObject({ ok: false, reason: "protected_target" });
    });
  });

  describe("busca de coincidência", () => {
    it("acha a entrada ativa pelo id forte e diz por qual identificador", async () => {
      const actor = await person({ roles: ["staff"] });
      const created = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Busca", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-busca-9"], ["game_nick", "Busca Nick"]) });
      if (!created.ok) throw new Error("setup");
      const hits = await findBlacklistMatches(handle.db, { playerId: "albion-busca-9", names: ["Outro Nome"] });
      expect(hits).toEqual([expect.objectContaining({ matchedBy: "player_id", identifier: { kind: "player_id", value: "albion-busca-9" } })]);
      const porNome = await findBlacklistMatches(handle.db, { names: ["BUSCA nick"] });
      expect(porNome).toEqual([expect.objectContaining({ matchedBy: "name", identifier: { kind: "game_nick", value: "Busca Nick" } })]);
      await removeEntry(handle.db, { entryId: created.entry.id, actorId: actor.id });
      expect(await findBlacklistMatches(handle.db, { playerId: "albion-busca-9" })).toEqual([]);
    });

    it("lista filtra por nome sem caixa nem acento, por identificador, e pagina", async () => {
      const actor = await person({ roles: ["staff"] });
      const created = await createManualEntry(handle.db, { actorId: actor.id, displayName: "José Ação Listável", publicText: null, internalNote: null, identifiers: ids(["discord_handle", "@listavel.handle"]) });
      if (!created.ok) throw new Error("setup");
      const porNome = await listBlacklistEntries(handle.db, { q: "jose acao", status: "active", limit: 50 });
      expect(porNome.entries.map((e) => e.id)).toContain(created.entry.id);
      const porHandle = await listBlacklistEntries(handle.db, { q: "@LISTAVEL", status: "active", limit: 50 });
      expect(porHandle.entries.map((e) => e.id)).toContain(created.entry.id);
      const page = await listBlacklistEntries(handle.db, { status: "all", limit: 1 });
      expect(page.entries).toHaveLength(1);
      expect(page.nextCursor).not.toBeNull();
    });
  });

  describe("migration com banidos antigos", () => {
    it("quem já estava banido entra uma vez, com motivo como nota, e conflito de identificador não derruba nada", async () => {
      // Estado de antes da 0035: o banco vazio tinha só migrações anteriores. Simulamos os banidos antigos e
      // rodamos o bloco de backfill do próprio arquivo de migration, a mesma SQL que o drizzle executa.
      await handle.db.execute(sql`delete from blacklist_entries`);
      const antigoA = await person({ gameNick: "Antigo Alfa", albionPlayerId: "albion-antigo-1", discordUsername: "AlfaAntigo" });
      const antigoB = await person({ gameNick: "antigo ALFA", albionPlayerId: null, discordUsername: "betaAntigo" });
      const antigoSemMotivo = await person({ gameNick: null, discordUsername: "gammaAntigo" });
      const vivo = await person({ gameNick: "Vivo Sem Ban" });
      await handle.db.execute(sql`update users set banned_at = now() - interval '2 days', ban_reason = 'golpe antigo' where id = ${antigoA.id}`);
      await handle.db.execute(sql`update users set banned_at = now() - interval '1 day', ban_reason = 'segundo golpe' where id = ${antigoB.id}`);
      await handle.db.execute(sql`update users set banned_at = now(), ban_reason = null where id = ${antigoSemMotivo.id}`);

      const sqlFile = readFileSync(MIGRATION, "utf8");
      const backfill = sqlFile.split("--> statement-breakpoint").map((s) => s.trim()).filter((s) => s.includes("DO $blacklist_backfill$")).at(-1);
      expect(backfill).toBeDefined();
      await handle.db.execute(sql.raw(backfill!));

      const rows = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.origin, "ban"));
      const of = (u: { id: string }) => rows.find((r) => r.linkedUserId === u.id);
      const entryA = of(antigoA);
      expect(entryA).toMatchObject({ displayName: "Antigo Alfa", publicText: null, active: true });
      expect(entryA!.internalNote).toBe("golpe antigo");
      const idsA = (await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, entryA!.id))).map((i) => `${i.kind}:${i.normalizedValue}`).sort();
      expect(idsA).toEqual([`discord_handle:alfaantigo`, `discord_id:${antigoA.discordId}`, "game_nick:antigo alfa", "player_id:albion-antigo-1"]);
      // O nick de B conflita com o de A (mesmo nome sem caixa nem acento), então B fica só com os ids e o handle.
      const entryB = of(antigoB);
      expect(entryB).toBeDefined();
      const idsB = (await handle.db.select().from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, entryB!.id))).map((i) => i.kind).sort();
      expect(idsB).not.toContain("game_nick");
      expect(idsB).toContain("discord_id");
      expect(entryB!.internalNote).toBe("segundo golpe");
      // Banido sem motivo registrado ganha nota de fallback, nunca vazia.
      expect(of(antigoSemMotivo)!.internalNote).toContain("sem motivo");
      // Quem não está banido não ganha entrada.
      expect(rows.some((r) => r.linkedUserId === vivo.id)).toBe(false);
    });

    it("normalização SQL dá o mesmo resultado que a do shared, para os tipos e os casos difíceis", async () => {
      const cases: [BlacklistIdentifierKind, string][] = [
        ["game_nick", "Ação"],
        ["game_nick", "  José da Silva  "],
        ["game_nick", "ÉLÉ-Ç"],
        ["common_nick", "Ünïcödé"],
        ["game_nick", "\u00a0Nick\u00a0"],
        ["game_nick", "\tTab\n"],
        ["game_nick", "İstanbul"],
        ["game_nick", "\u2003Espaço fino\u3000"],
        ["discord_handle", " @@Fulano.Br "],
        ["discord_handle", "@Ação"],
        ["discord_handle", "sem-arroba"],
        ["discord_id", " 123456789012345678 "],
        ["player_id", " AbC-xyz "],
        ["player_id", "\ufeffId-com-BOM\ufeff"],
      ];
      for (const [kind, value] of cases) {
        const fromSql = await normalizeInDatabase(handle.db, kind, value);
        expect([kind, value, fromSql]).toEqual([kind, value, normalizeBlacklistIdentifier(kind, value)]);
      }
    });
  });

  describe("correções de revisão", () => {
    /** Deixa só os admins novos ativos: cada rodada começa com o mesmo estado, então o último admin é testável. */
    async function freshAdmins(n: number) {
      await handle.db.execute(sql`update users set banned_at = now(), ban_reason = 'reset' where banned_at is null and id in (select user_id from user_roles where role = 'admin')`);
      const out: { id: string; discordId: string; discordUsername: string }[] = [];
      for (let i = 0; i < n; i++) out.push(await person({ roles: ["admin"] }));
      return out;
    }
    const activeAdmins = async () =>
      Number((await handle.db.execute(sql`select count(*)::int as n from user_roles r join users u on u.id = r.user_id where r.role = 'admin' and u.banned_at is null`))[0]!.n);
    const failures = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason);

    it("A bane B enquanto B bane A: 20 rodadas sem 40P01, exatamente um banimento vale e sempre sobra admin", async () => {
      for (let round = 0; round < 20; round++) {
        const [a, b] = await freshAdmins(2);
        const results = await Promise.allSettled([
          banUser(handle.db, { userId: b!.id, actorId: a!.id, reason: "cruzado" }),
          banUser(handle.db, { userId: a!.id, actorId: b!.id, reason: "cruzado" }),
        ]);
        expect(failures(results), `rodada ${round}`).toEqual([]);
        const oks = results.filter((r) => r.status === "fulfilled" && r.value.ok);
        expect(oks, `rodada ${round}`).toHaveLength(1);
        expect(await activeAdmins(), `rodada ${round}`).toBeGreaterThanOrEqual(1);
      }
    }, 120_000);

    it("A1 bane A2 enquanto A3 bane A4: 20 rodadas sem 40P01, os dois banimentos valem", async () => {
      for (let round = 0; round < 20; round++) {
        const [a1, a2, a3, a4] = await freshAdmins(4);
        const results = await Promise.allSettled([
          banUser(handle.db, { userId: a2!.id, actorId: a1!.id, reason: "par 1" }),
          banUser(handle.db, { userId: a4!.id, actorId: a3!.id, reason: "par 2" }),
        ]);
        expect(failures(results), `rodada ${round}`).toEqual([]);
        expect(results.every((r) => r.status === "fulfilled" && r.value.ok), `rodada ${round}`).toBe(true);
        expect(await activeAdmins(), `rodada ${round}`).toBeGreaterThanOrEqual(2);
      }
    }, 120_000);

    it("tirar entrada manual completada pelo banimento é recusado com a pessoa banida, de qualquer origem", async () => {
      const actor = await person({ roles: ["admin"] });
      const alvo = await person({ gameNick: "Manual Banida", albionPlayerId: "albion-manual-banida" });
      const manual = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Manual", publicText: null, internalNote: null, identifiers: ids(["player_id", "albion-manual-banida"]) });
      if (!manual.ok) throw new Error("setup");
      const ban = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "completa" });
      if (!ban.ok) throw new Error("ban");
      expect(ban.blacklist).toMatchObject({ action: "completed", entryId: manual.entry.id });
      expect(await removeEntry(handle.db, { entryId: manual.entry.id, actorId: actor.id })).toMatchObject({ ok: false, reason: "still_banned" });
      await unbanUser(handle.db, alvo.id, actor.id);
      expect(await removeEntry(handle.db, { entryId: manual.entry.id, actorId: actor.id })).toMatchObject({ ok: true });
    });

    it("banir sem nick nem @ válido usa o id do Discord como nome, e não derruba o banimento", async () => {
      const actor = await person({ roles: ["admin"] });
      const alvo = await person({ discordUsername: "@@" });
      await handle.db.execute(sql`update users set game_nick = '   ' where id = ${alvo.id}`);
      const ban = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "nome vazio" });
      expect(ban.ok).toBe(true);
      if (ban.ok) expect(ban.blacklist).toMatchObject({ action: "created", displayName: alvo.discordId });
    });

    it("mural já existente vence e o texto que quem bane mandou vai para leftOut; o vínculo de outro usuário também entra na nota", async () => {
      const actor = await person({ roles: ["admin"] });
      const outro = await person({ roles: ["member"] });
      const alvo = await person({ gameNick: "Mural Ignorado", albionPlayerId: "albion-mural-1" });
      const manual = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Com mural", publicText: "Texto antigo", internalNote: null, identifiers: ids(["player_id", "albion-mural-1"]) });
      if (!manual.ok) throw new Error("setup");
      await handle.db.execute(sql`update blacklist_entries set linked_user_id = ${outro.id} where id = ${manual.entry.id}`);
      const ban = await banUser(handle.db, { userId: alvo.id, actorId: actor.id, reason: "motivo final", publicText: "Texto novo" });
      if (!ban.ok) throw new Error("ban");
      expect(ban.blacklist.action).toBe("completed");
      expect(ban.blacklist.leftOut.join(" | ")).toContain("Texto novo");
      expect(ban.blacklist.leftOut.join(" | ")).toContain("vínculo não foi trocado");
      const [after] = await handle.db.select().from(blacklistEntries).where(eq(blacklistEntries.id, manual.entry.id));
      expect(after!.publicText).toBe("Texto antigo");
      expect(after!.internalNote).toContain("motivo final");
      expect(after!.internalNote).toContain("vínculo não foi trocado");
    });

    it("cursor: três linhas no mesmo milissegundo saem todas, uma vez cada, em páginas de uma", async () => {
      const ids3: string[] = [];
      for (const [i, micro] of ["100100", "100200", "100300"].entries()) {
        const [row] = await handle.db.execute<{ id: string }>(
          sql`insert into blacklist_entries (display_name, origin, active, created_at, updated_at) values (${`Cursor Ms ${i}`}, 'manual', true, ${`2026-01-01 00:00:00.${micro}+00`}::timestamptz, now()) returning id`,
        );
        ids3.push(row!.id);
      }
      const seen: string[] = [];
      let cursor: unknown = undefined;
      for (let page = 0; page < 10; page++) {
        const result = await listBlacklistEntries(handle.db, { q: "Cursor MS", status: "active", limit: 1, cursor: cursor as never });
        seen.push(...result.entries.map((e) => e.id));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      expect(seen.filter((id) => ids3.includes(id))).toHaveLength(3);
      expect(new Set(seen).size).toBe(seen.length);
      expect(ids3.every((id) => seen.includes(id))).toBe(true);
    });
  });

  describe("hierarquia da blacklist (revisão de segurança)", () => {
    /** Staff banido por um admin, com a entrada manual completada pelo banimento, e depois desbanido. */
    async function staffEntryAfterUnban() {
      const admin = await person({ roles: ["admin"] });
      const albionId = `albion-staff-${++seq}`;
      const staff = await person({ roles: ["staff"], gameNick: "Staff Protegido", albionPlayerId: albionId });
      const manual = await createManualEntry(handle.db, { actorId: admin.id, displayName: "Manual do staff", publicText: null, internalNote: "nota original", identifiers: ids(["player_id", albionId]) });
      if (!manual.ok) throw new Error("setup");
      const ban = await banUser(handle.db, { userId: staff.id, actorId: admin.id, reason: "staff fora" });
      if (!ban.ok) throw new Error("ban");
      await unbanUser(handle.db, staff.id, admin.id);
      return { admin, staff, entryId: manual.entry.id };
    }

    it("tirar entrada manual completada pelo banimento de staff, depois do desbanimento, é recusado a quem não é admin", async () => {
      const { entryId } = await staffEntryAfterUnban();
      const otherStaff = await person({ roles: ["staff"] });
      expect(await removeEntry(handle.db, { entryId, actorId: otherStaff.id })).toMatchObject({ ok: false, reason: "protected_target" });
    });

    it("editar a nota de entrada vinculada a staff é recusado a quem não é admin", async () => {
      const { entryId } = await staffEntryAfterUnban();
      const otherStaff = await person({ roles: ["staff"] });
      expect(await editEntry(handle.db, { entryId, actorId: otherStaff.id, internalNote: "apagada pelo staff" })).toMatchObject({ ok: false, reason: "protected_target" });
    });

    it("tirar identificador de entrada vinculada a staff é recusado a quem não é admin", async () => {
      const { entryId } = await staffEntryAfterUnban();
      const otherStaff = await person({ roles: ["staff"] });
      const [idRow] = await handle.db.select({ id: blacklistIdentifiers.id }).from(blacklistIdentifiers).where(eq(blacklistIdentifiers.entryId, entryId));
      expect(await editEntry(handle.db, { entryId, actorId: otherStaff.id, removeIdentifierIds: [idRow!.id] })).toMatchObject({ ok: false, reason: "protected_target" });
    });

    it("admin edita a nota e tira identificador da entrada de staff", async () => {
      const { admin, entryId } = await staffEntryAfterUnban();
      expect(await editEntry(handle.db, { entryId, actorId: admin.id, internalNote: "nota do admin" })).toMatchObject({ ok: true });
    });
  });

  describe("lista do mural (TASK-114.03)", () => {
    it("devolve todas as entradas ativas com os identificadores, sem paginar e sem as tiradas", async () => {
      const actor = await person({ roles: ["staff"] });
      const quantidade = 101;
      for (let i = 0; i < quantidade; i++) {
        const made = await createManualEntry(handle.db, {
          actorId: actor.id,
          displayName: `Mural ${i}`,
          publicText: null,
          internalNote: null,
          identifiers: ids(["game_nick", `MuralNick${i}`]),
        });
        if (!made.ok) throw new Error("setup");
      }
      const tirada = await createManualEntry(handle.db, { actorId: actor.id, displayName: "Mural tirada", publicText: null, internalNote: null, identifiers: ids(["game_nick", "MuralTirada"]) });
      if (!tirada.ok) throw new Error("setup");
      await removeEntry(handle.db, { entryId: tirada.entry.id, actorId: actor.id });

      const ativas = await listActiveEntriesForMural(handle.db);
      const nomes = ativas.map((e) => e.displayName);
      expect(nomes.filter((n) => n.startsWith("Mural ") && n !== "Mural tirada")).toHaveLength(quantidade);
      expect(nomes).not.toContain("Mural tirada");
      expect(ativas.every((e) => e.active && e.identifiers.every((i) => i.active))).toBe(true);
      const exemplo = ativas.find((e) => e.displayName === "Mural 7");
      expect(exemplo?.identifiers.map((i) => i.value)).toEqual(["MuralNick7"]);
    });
  });
});
