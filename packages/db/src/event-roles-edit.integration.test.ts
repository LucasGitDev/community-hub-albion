import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addEventRole,
  applyEventTransition,
  createDb,
  createEvent,
  getEvent,
  joinEventRole,
  listEventRoles,
  listEventSignups,
  removeEventRole,
  renameEventRole,
  runMigrations,
  saveEventTemplate,
  schema,
  upsertUserByDiscordId,
  type DbHandle,
} from "./index.js";

/**
 * Roles do evento já criado (TASK-092, ME6) contra Postgres real. O que estes testes provam: adicionar,
 * renomear e tirar fazem só o que a regra diz em cada estado; tirar marca `removed_at` e preserva o
 * histórico de inscrições canceladas; o nome volta depois de tirado; o template e os outros eventos não
 * mudam; e uma remoção disputada com uma inscrição nunca deixa inscrição ativa numa role tirada.
 */

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de roles do evento não podem ser pulados");

type State = "draft" | "open" | "closed" | "running" | "finished" | "cancelled" | "archived";

describe.skipIf(!baseUrl)("roles do evento já criado (TASK-092, Postgres real)", () => {
  let handle: DbHandle;
  let second: DbHandle;
  let templateId: string;
  let owner: string;
  let tankCatalogId: string;
  let scoutCatalogId: string;
  let seq = 0;

  const user = async () => {
    const discordId = `92000000000000${String(++seq).padStart(4, "0")}`;
    return (await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `roles${seq}` })).id;
  };

  /** Evento criado no template (Tank 1, Healer 1) levado ao estado pedido pelas transições reais. */
  const eventIn = async (state: State) => {
    const created = await createEvent(handle.db, { templateId, name: `Roles ${++seq}`, description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const id = created.event.id;
    const steps: Record<State, string[]> = {
      draft: [],
      open: ["open"],
      closed: ["open", "closed"],
      running: ["open", "running"],
      finished: ["open", "running", "finished"],
      cancelled: ["cancelled"],
      archived: ["open", "running", "finished", "archived"],
    };
    for (const step of steps[state]) {
      const moved = await applyEventTransition(handle.db, id, step as Parameters<typeof applyEventTransition>[2]);
      if (!moved.ok) throw new Error(`não chegou em ${state}: ${step}`);
    }
    // Ids das roles na criação: a DTO vem do snapshot, e o id da vaga não muda com o nome.
    const slot = (name: string) => {
      const found = created.event.roles.find((r) => r.name === name);
      if (!found) throw new Error(`sem role ${name}`);
      return found;
    };
    return { id, slot };
  };

  const slotRow = async (slotId: string) => (await handle.db.select().from(schema.eventRoleSlots).where(eq(schema.eventRoleSlots.id, slotId)))[0]!;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_db_roles_edit`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    second = createDb(target.toString());

    const roles = await listEventRoles(handle.db);
    tankCatalogId = roles.find((r) => r.name === "Tank")!.id;
    scoutCatalogId = roles.find((r) => r.name === "Scout")!.id;
    const saved = await saveEventTemplate(handle.db, {
      name: "Template de roles do evento",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: tankCatalogId, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
    owner = await user();
  }, 60_000);

  afterAll(async () => {
    await second?.close();
    await handle?.close();
  });

  describe("adicionar", () => {
    it.each([
      ["rascunho", "draft"],
      ["aberto", "open"],
      ["fechado", "closed"],
      ["em andamento", "running"],
    ] as const)("aceita nome livre com o evento %s e a role entra no fim da ordem", async (_nome, state) => {
      const { id } = await eventIn(state);
      const result = await addEventRole(handle.db, { eventId: id, name: "  Guilda Livre ", slots: 3, buffunfaValue: 40n, limit: 24 });
      expect(result).toMatchObject({ ok: true, name: "Guilda Livre", slots: 3, buffunfaValue: 40n });
      const event = await getEvent(handle.db, id);
      expect(event!.roles.map((r) => r.name)).toEqual(["Tank", "Healer", "Guilda Livre"]);
      expect(event!.roles[2]).toMatchObject({ roleId: null, slots: 3, buffunfaValue: "40", buffunfaMin: "40", buffunfaMax: "40" });
    });

    it("copia o nome do catálogo quando a role vem dele", async () => {
      const { id } = await eventIn("open");
      const result = await addEventRole(handle.db, { eventId: id, roleId: scoutCatalogId, slots: 2, buffunfaValue: 0n, limit: 24 });
      expect(result).toMatchObject({ ok: true, name: "Scout", slots: 2 });
      const event = await getEvent(handle.db, id);
      expect(event!.roles.at(-1)).toMatchObject({ roleId: scoutCatalogId, name: "Scout" });
    });

    it("recusa nome repetido entre as vivas, sem diferença de caixa nem espaço nas pontas", async () => {
      const { id } = await eventIn("open");
      const result = await addEventRole(handle.db, { eventId: id, name: "  healer ", slots: 1, buffunfaValue: 0n, limit: 24 });
      expect(result).toEqual({ ok: false, reason: "name_taken", name: "healer" });
      expect((await getEvent(handle.db, id))!.roles).toHaveLength(2);
    });

    it("recusa quando o evento já tem o limite de roles", async () => {
      const { id } = await eventIn("open");
      expect(await addEventRole(handle.db, { eventId: id, name: "Extra", slots: 1, buffunfaValue: 0n, limit: 2 })).toEqual({ ok: false, reason: "limit", limit: 2 });
    });

    it("recusa role de catálogo que não existe", async () => {
      const { id } = await eventIn("open");
      const missing = "00000000-0000-4000-8000-0000000000aa";
      expect(await addEventRole(handle.db, { eventId: id, roleId: missing, slots: 1, buffunfaValue: 0n, limit: 24 })).toEqual({ ok: false, reason: "unknown_catalog_role" });
    });

    it.each([
      ["finalizado", "finished", "finished"],
      ["cancelado", "cancelled", "cancelled"],
      ["arquivado", "archived", "archived"],
    ] as const)("recusa com o evento %s e não grava nada", async (_nome, state, status) => {
      const { id } = await eventIn(state);
      expect(await addEventRole(handle.db, { eventId: id, name: "Tarde", slots: 1, buffunfaValue: 0n, limit: 24 })).toEqual({ ok: false, reason: "not_editable", status });
      expect((await getEvent(handle.db, id))!.roles).toHaveLength(2);
    });
  });

  describe("renomear", () => {
    it("mantém a vaga e os inscritos, e as ativas mostram o nome novo", async () => {
      const { id, slot } = await eventIn("open");
      const healer = slot("Healer");
      const who = await user();
      const joined = await joinEventRole(handle.db, { eventId: id, userId: who, slotId: healer.id });
      expect(joined.ok).toBe(true);

      const result = await renameEventRole(handle.db, { eventId: id, slotId: healer.id, name: "Cura" });
      expect(result).toMatchObject({ ok: true, changed: true, before: "Healer", after: "Cura", slotId: healer.id, signupsRenamed: 1 });
      const signups = (await listEventSignups(handle.db, id)).filter((s) => s.slotId === healer.id);
      expect(signups).toHaveLength(1);
      expect(signups[0]!.roleName).toBe("Cura");
      expect((await getEvent(handle.db, id))!.roles.find((r) => r.id === healer.id)?.name).toBe("Cura");
    });

    it("cancelada mantém o nome antigo: o histórico não muda", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      const who = await user();
      await joinEventRole(handle.db, { eventId: id, userId: who, slotId: tank.id });
      await joinEventRole(handle.db, { eventId: id, userId: who, slotId: slot("Healer").id });
      const cancelled = (await listEventSignups(handle.db, id)).find((s) => s.userId === who && s.status === "cancelled");
      expect(cancelled?.roleName).toBe("Tank");
      await renameEventRole(handle.db, { eventId: id, slotId: tank.id, name: "Escudo" });
      const after = (await listEventSignups(handle.db, id)).find((s) => s.id === cancelled!.id);
      expect(after?.roleName).toBe("Tank");
    });

    it("recusa nome repetido entre as vivas e aceita o próprio nome sem gravar", async () => {
      const { id, slot } = await eventIn("open");
      expect(await renameEventRole(handle.db, { eventId: id, slotId: slot("Tank").id, name: "healer" })).toEqual({ ok: false, reason: "name_taken", name: "healer" });
      expect(await renameEventRole(handle.db, { eventId: id, slotId: slot("Tank").id, name: "Tank " })).toMatchObject({ ok: true, changed: false });
    });

    it("recusa role tirada e role de outro evento", async () => {
      const { id, slot } = await eventIn("open");
      const other = await eventIn("open");
      expect(await renameEventRole(handle.db, { eventId: id, slotId: other.slot("Tank").id, name: "Nada" })).toEqual({ ok: false, reason: "unknown_role" });
      await removeEventRole(handle.db, { eventId: id, slotId: slot("Healer").id });
      expect(await renameEventRole(handle.db, { eventId: id, slotId: slot("Healer").id, name: "Nada" })).toEqual({ ok: false, reason: "unknown_role" });
    });
  });

  describe("tirar", () => {
    it("recusa com inscrição confirmada ou na espera, dizendo quantas pessoas mover", async () => {
      const { id, slot } = await eventIn("open");
      const tank = slot("Tank");
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: tank.id });
      expect(await removeEventRole(handle.db, { eventId: id, slotId: tank.id })).toEqual({ ok: false, reason: "has_signups", roleName: "Tank", active: 2 });
      expect((await slotRow(tank.id)).removedAt).toBeNull();
    });

    it("marca removed_at, some da lista viva e preserva o histórico cancelado", async () => {
      const { id, slot } = await eventIn("open");
      const healer = slot("Healer");
      const who = await user();
      await joinEventRole(handle.db, { eventId: id, userId: who, slotId: healer.id });
      await joinEventRole(handle.db, { eventId: id, userId: who, slotId: slot("Tank").id });
      expect(await removeEventRole(handle.db, { eventId: id, slotId: healer.id })).toEqual({ ok: true, roleName: "Healer", slotId: healer.id });

      expect((await slotRow(healer.id)).removedAt).toBeInstanceOf(Date);
      const event = await getEvent(handle.db, id);
      expect(event!.roles.map((r) => r.name)).toEqual(["Tank"]);
      expect(event!.totalSlots).toBe(1);
      const history = (await listEventSignups(handle.db, id)).filter((s) => s.slotId === healer.id);
      expect(history).toHaveLength(1);
      expect(history[0]!.status).toBe("cancelled");
      expect(history[0]!.roleName).toBe("Healer");
    });

    it("recusa tirar a última role viva", async () => {
      const { id, slot } = await eventIn("open");
      await removeEventRole(handle.db, { eventId: id, slotId: slot("Healer").id });
      expect(await removeEventRole(handle.db, { eventId: id, slotId: slot("Tank").id })).toEqual({ ok: false, reason: "last_role" });
    });

    it("libera o nome para voltar depois de tirado", async () => {
      const { id, slot } = await eventIn("open");
      const healer = slot("Healer");
      await removeEventRole(handle.db, { eventId: id, slotId: healer.id });
      expect(await addEventRole(handle.db, { eventId: id, name: "healer", slots: 1, buffunfaValue: 0n, limit: 24 })).toMatchObject({ ok: true, name: "healer" });
    });

    it("não dá para entrar numa role tirada: o caminho de inscrição relê removed_at", async () => {
      const { id, slot } = await eventIn("open");
      const healer = slot("Healer");
      await removeEventRole(handle.db, { eventId: id, slotId: healer.id });
      expect(await joinEventRole(handle.db, { eventId: id, userId: await user(), slotId: healer.id })).toEqual({ ok: false, reason: "unknown_role" });
    });

    it.each([
      ["finalizado", "finished", "finished"],
      ["cancelado", "cancelled", "cancelled"],
      ["arquivado", "archived", "archived"],
    ] as const)("recusa com o evento %s", async (_nome, state, status) => {
      const { id, slot } = await eventIn(state);
      expect(await removeEventRole(handle.db, { eventId: id, slotId: slot("Tank").id })).toEqual({ ok: false, reason: "not_editable", status });
    });

    it("não muda o template nem os outros eventos", async () => {
      const { id, slot } = await eventIn("open");
      const other = await eventIn("open");
      await addEventRole(handle.db, { eventId: id, name: "Só aqui", slots: 1, buffunfaValue: 0n, limit: 24 });
      await removeEventRole(handle.db, { eventId: id, slotId: slot("Healer").id });
      expect((await getEvent(handle.db, other.id))!.roles.map((r) => r.name)).toEqual(["Tank", "Healer"]);
      const saved = await handle.db.select().from(schema.eventTemplateRoles).where(eq(schema.eventTemplateRoles.templateId, templateId));
      expect(saved).toHaveLength(2);
    });
  });

  describe("corrida entre remover e inscrever", () => {
    it.each([1, 2, 3, 4, 5])("nunca deixa inscrição ativa em role tirada (rodada %i)", async () => {
      const { id, slot } = await eventIn("open");
      const healer = slot("Healer");
      const [removal, join] = await Promise.all([
        removeEventRole(handle.db, { eventId: id, slotId: healer.id }),
        joinEventRole(second.db, { eventId: id, userId: await user(), slotId: healer.id }),
      ]);
      // Ou a remoção vai primeiro (a inscrição recusa, role não existe mais) ou a inscrição vai primeiro
      // (a remoção recusa, dizendo que há 1 pessoa). Nos dois casos não sobra inscrição ativa na role tirada.
      const row = await slotRow(healer.id);
      const active = (await listEventSignups(handle.db, id)).filter((s) => s.slotId === healer.id && (s.status === "confirmed" || s.status === "waitlist"));
      if (removal.ok) {
        expect(join.ok).toBe(false);
        expect(row.removedAt).toBeInstanceOf(Date);
        expect(active).toHaveLength(0);
      } else {
        expect(removal).toEqual({ ok: false, reason: "has_signups", roleName: "Healer", active: 1 });
        expect(join.ok).toBe(true);
        expect(row.removedAt).toBeNull();
      }
    });
  });
});
