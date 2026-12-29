import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createDb, createEvent, getLedgerBalance, grantRole, insertLedgerEntry, listEventRoles, runMigrations, saveEventTemplate, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { EVENT_BUTTON_REPLIES } from "../domain/event-embed.js";
import { entryFeeLabel, formatAmount, type EventDto, type Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { DB_HANDLE } from "../db/db.module.js";
import type { EmbedView } from "../domain/embed-view.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { AccountService } from "../members/account.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EventSignupInteractions, type EventButtonInteraction } from "./event-signup.interactions.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: a edição do evento não pode pular os testes de sync");

const MAIN = "710000000000000001";
const ALLIES = "710000000000000002";

const discordError = (code: number) => Object.assign(new Error(`Discord ${code}`), { code });

function fakeClick(discordId: string) {
  return {
    user: { id: discordId, username: `user-${discordId.slice(-4)}`, globalName: null, avatar: null },
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  } satisfies EventButtonInteraction;
}

const answer = (i: ReturnType<typeof fakeClick>) => (i.editReply.mock.calls.at(-1)?.[0] as { content: string } | undefined)?.content;
/** Último embed que o gateway recebeu; `calls` é do mock do gateway. */
const lastView = (calls: { mock: { calls: unknown[][] } }): EmbedView | undefined => calls.mock.calls.at(-1)?.at(-1) as EmbedView | undefined;
const viewText = (view: EmbedView | undefined) => JSON.stringify(view ?? {});

describe.skipIf(!baseUrl)("edição de nome, descrição e taxa refaz o embed e publica na timeline (TASK-095, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let events: EventsService;
  let interactions: EventSignupInteractions;
  let close: () => Promise<void>;
  let templateId: string;
  let owner: string;
  let seq = 0;
  let posted = 0;
  const timeline = new FakeTimelinePublisher();
  // Canal de eventos atual (TASK-122, item 4): o teste de troca muda isto; os demais ficam em MAIN.
  let currentMain = MAIN;
  const gateway = {
    mainChannelId: () => currentMain,
    postEvent: vi.fn<EventsChannelGateway["postEvent"]>(),
    editEvent: vi.fn<EventsChannelGateway["editEvent"]>(),
    postCopy: vi.fn<EventsChannelGateway["postCopy"]>(),
    editCopy: vi.fn<EventsChannelGateway["editCopy"]>(),
    deleteCopy: vi.fn<EventsChannelGateway["deleteCopy"]>(),
  };
  let embeds: EventEmbedService;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_event_edit_sync`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventsService,
        EventSignupsService,
        EventEmbedService,
        EventSignupInteractions,
        AccountService,
        { provide: DB_HANDLE, useValue: handle },
        { provide: TIMELINE_PUBLISHER, useValue: timeline },
        { provide: AUTH_ENV, useValue: { BOOTSTRAP_ADMIN_DISCORD_IDS: [] } },
        { provide: EVENTS_CHANNEL_GATEWAY, useValue: gateway },
      ],
    }).compile();
    moduleRef.useLogger(false);
    const app = await moduleRef.init();
    events = moduleRef.get(EventsService);
    embeds = moduleRef.get(EventEmbedService);
    interactions = moduleRef.get(EventSignupInteractions);
    close = () => app.close();

    owner = await member("760000000000000001", ["member", "caller"]);
    const roles = await listEventRoles(handle.db);
    const saved = await saveEventTemplate(handle.db, {
      name: "Template da edição",
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0n, buffunfaMax: 0n },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: 0n, buffunfaMax: 0n },
      ],
    });
    if (!saved.ok) throw new Error(saved.reason);
    templateId = saved.template.id;
  }, 60_000);

  afterAll(async () => {
    await close?.();
    await handle?.close();
  });

  beforeEach(() => {
    timeline.clear();
    gateway.postEvent.mockReset().mockImplementation(async () => `88800000000000${String(++posted).padStart(4, "0")}`);
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.postCopy.mockReset().mockImplementation(async () => `99900000000000${String(++posted).padStart(4, "0")}`);
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    gateway.deleteCopy.mockReset().mockResolvedValue(undefined);
  });

  async function member(discordId: string, roles: Role[]) {
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${discordId.slice(-4)}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    return user.id;
  }

  const newMember = async () => {
    const discordId = `76000000000000${String(++seq + 10).padStart(4, "0")}`;
    return { id: await member(discordId, ["member"]), discordId };
  };

  /** Cria e abre um evento; a abertura publica o embed pelo hook de transição. */
  async function openEvent(name: string, entryFee = 0n): Promise<EventDto> {
    const created = await createEvent(handle.db, { templateId, name, description: "Descrição original", startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    if (entryFee > 0n) await events.setEntryFee(created.event.id, entryFee, owner);
    const result = await events.transition(created.event.id, "open", owner);
    if (!result.ok) throw new Error("não abriu");
    return (await events.get(created.event.id))!;
  }

  const tankOf = async (eventId: string) => (await events.get(eventId))!.roles.find((r) => r.name === "Tank")!.id;

  describe("mensagem original e cópias (AC#1, AC#2)", () => {
    it.each([
      ["nome", { name: "Nome trocado", description: "Descrição original" }, "Nome trocado"],
      ["descrição", { name: "Nome original", description: "Descrição trocada" }, "Descrição trocada"],
    ])("mudar o %s no painel edita a mensagem original sem nova inscrição (AC#1)", async (_campo, fields, texto) => {
      const event = await openEvent("Evento base");
      gateway.editEvent.mockClear();
      await events.update(event.id, fields, owner);
      expect(gateway.editEvent).toHaveBeenCalledTimes(1);
      expect(gateway.editEvent.mock.calls[0]?.[0]).toBe(event.discordMessageId);
      expect(viewText(lastView(gateway.editEvent))).toContain(texto);
    });

    it("mudar a taxa edita a mensagem original com o valor novo (AC#1)", async () => {
      const event = await openEvent("Original taxa", 10n);
      gateway.editEvent.mockClear();
      await events.setEntryFee(event.id, 25n, owner);
      expect(gateway.editEvent).toHaveBeenCalledTimes(1);
      expect(viewText(lastView(gateway.editEvent))).toContain(entryFeeLabel(25n));
    });

    it.each([
      ["nome", (id: string) => events.update(id, { name: "Cópia nova", description: "Descrição original" }, owner), "Cópia nova"],
      ["descrição", (id: string) => events.update(id, { name: "Cópia original", description: "Cópia descrita" }, owner), "Cópia descrita"],
      ["taxa", (id: string) => events.setEntryFee(id, 40n, owner), entryFeeLabel(40n)],
    ])("mudar a %s atualiza as cópias republicadas em outros canais (AC#2)", async (_campo, change, texto) => {
      const event = await openEvent("Evento com cópia", 5n);
      await embeds.republish(event.id, { id: ALLIES, name: "aliados" }, owner);
      expect(gateway.postCopy).toHaveBeenCalledTimes(1);
      gateway.editCopy.mockClear();
      await change(event.id);
      expect(gateway.editCopy).toHaveBeenCalledTimes(1);
      expect(gateway.editCopy.mock.calls[0]?.[0]).toBe(ALLIES);
      expect(viewText(lastView(gateway.editCopy))).toContain(texto);
    });
  });

  it("evento ainda não publicado: a edição grava, não toca no Discord e não quebra (AC#3)", async () => {
    const created = await createEvent(handle.db, { templateId, name: "Rascunho", description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
    if (!created.ok) throw new Error(created.reason);
    const updated = await events.update(created.event.id, { name: "Rascunho editado", description: "agora com texto" }, owner);
    expect(updated?.name).toBe("Rascunho editado");
    await events.setEntryFee(created.event.id, 15n, owner);
    expect(gateway.postEvent).not.toHaveBeenCalled();
    expect(gateway.editEvent).not.toHaveBeenCalled();
    expect(gateway.postCopy).not.toHaveBeenCalled();
    expect((await events.get(created.event.id))!.name).toBe("Rascunho editado");
  });

  it("mensagem apagada no Discord não quebra a edição e o embed volta enquanto a inscrição está aberta (AC#3)", async () => {
    const event = await openEvent("Apagada aberta");
    gateway.editEvent.mockRejectedValueOnce(discordError(10008));
    const updated = await events.update(event.id, { name: "Apagada editada", description: null }, owner);
    expect(updated?.name).toBe("Apagada editada");
    expect(gateway.postEvent).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringContaining("Apagada editada") }));
    expect((await events.get(event.id))!.discordMessageId).toBeTruthy();
  });

  it("falha do Discord ao atualizar não desfaz nem recusa a edição já gravada (AC#4)", async () => {
    const event = await openEvent("Discord caiu", 10n);
    gateway.editEvent.mockRejectedValue(discordError(50013));
    gateway.editCopy.mockRejectedValue(discordError(50013));
    await events.update(event.id, { name: "Gravado mesmo assim", description: "descrição nova" }, owner);
    await events.setEntryFee(event.id, 30n, owner);
    gateway.editEvent.mockReset().mockResolvedValue(undefined);
    gateway.editCopy.mockReset().mockResolvedValue(undefined);
    const stored = (await events.get(event.id))!;
    expect(stored.name).toBe("Gravado mesmo assim");
    expect(stored.description).toBe("descrição nova");
    expect(stored.entryFee).toBe("30");
    expect(timeline.ofAction("event.name_changed")).toHaveLength(1);
  });

  describe("timeline (ME8, AC#5)", () => {
    it("publica um registro por campo com ator, evento, valor anterior e valor novo", async () => {
      const event = await openEvent("Timeline nome", 10n);
      timeline.clear();
      await events.update(event.id, { name: "Timeline nome corrigido", description: "Descrição original" }, owner);
      const renamed = timeline.only("event.name_changed");
      expect(renamed).toMatchObject({
        recordId: event.id,
        target: { id: event.id },
        actor: { kind: "user", userId: owner },
        details: [
          { name: "Antes", value: "Timeline nome" },
          { name: "Depois", value: "Timeline nome corrigido" },
        ],
      });
      expect(timeline.actions()).toEqual(["event.name_changed"]);

      timeline.clear();
      await events.setEntryFee(event.id, 25n, owner);
      expect(timeline.only("event.entry_fee_changed")).toMatchObject({
        recordId: event.id,
        actor: { kind: "user", userId: owner },
        details: [
          { name: "Antes", value: formatAmount(10n, "buffunfa") },
          { name: "Depois", value: formatAmount(25n, "buffunfa") },
        ],
      });
    });

    it("descrição que sai de vazia aparece como (vazio) antes e com o texto depois", async () => {
      const created = await createEvent(handle.db, { templateId, name: "Sem descrição", description: null, startsAt: null, signupsCloseAt: null, ownerUserId: owner, createdBy: owner });
      if (!created.ok) throw new Error(created.reason);
      await events.update(created.event.id, { name: "Sem descrição", description: "Agora tem" }, owner);
      expect(timeline.only("event.description_changed").details).toEqual([
        { name: "Antes", value: "(vazio)" },
        { name: "Depois", value: "Agora tem" },
      ]);
    });

    it("salvar sem mudar nada não publica na timeline nem edita a mensagem (AC#5)", async () => {
      const event = await openEvent("Sem mudança", 10n);
      timeline.clear();
      gateway.editEvent.mockClear();
      gateway.editCopy.mockClear();
      await events.update(event.id, { name: "Sem mudança", description: "Descrição original" }, owner);
      await events.setEntryFee(event.id, 10n, owner);
      expect(timeline.entries).toEqual([]);
      expect(gateway.editEvent).not.toHaveBeenCalled();
      expect(gateway.editCopy).not.toHaveBeenCalled();
    });

    it("editar nome e taxa juntos gera um registro para cada campo, nessa ordem", async () => {
      const event = await openEvent("Dois campos", 5n);
      timeline.clear();
      await events.update(event.id, { name: "Dois campos novos", description: "Descrição original" }, owner);
      await events.setEntryFee(event.id, 6n, owner);
      expect(timeline.actions()).toEqual(["event.name_changed", "event.entry_fee_changed"]);
    });
  });

  it("quem se inscreve depois da troca de taxa paga e vê o valor realmente cobrado (AC#6)", async () => {
    const event = await openEvent("Taxa trocada");
    await events.setEntryFee(event.id, 25n, owner);
    expect(viewText(lastView(gateway.editEvent))).toContain(entryFeeLabel(25n));

    const membro = await newMember();
    await insertLedgerEntry(handle.db, { userId: membro.id, currency: "buffunfa", amount: 100n, kind: "adjustment", memo: "saldo do teste" });
    const click = fakeClick(membro.discordId);
    await interactions.onJoin([click], await tankOf(event.id));

    expect(answer(click)).toBe(`${EVENT_BUTTON_REPLIES.confirmed("Tank")}\n${EVENT_BUTTON_REPLIES.charged(25n)}`);
    expect(answer(click)).not.toContain(EVENT_BUTTON_REPLIES.charged(10n));
    expect(await getLedgerBalance(handle.db, membro.id, "buffunfa")).toBe(75n);
  });

  describe("trocar o canal de eventos (TASK-122, item 4)", () => {
    afterEach(() => {
      currentMain = MAIN;
    });

    it("mensagem do canal antigo não trava a passada: posta no canal novo, grava o id novo e a seguinte só edita", async () => {
      const event = await openEvent("Troca de canal");
      const oldId = (await events.get(event.id))!.discordMessageId;
      expect(oldId).toBeTruthy();

      // No canal novo a mensagem antiga não existe: a edição responde Unknown Message (10008).
      currentMain = ALLIES;
      gateway.editEvent.mockImplementation(async (messageId) => {
        if (messageId === oldId) throw discordError(10008);
      });
      await embeds.syncOpenEvents();
      expect(gateway.editEvent).toHaveBeenCalledWith(oldId, expect.anything());
      const newId = (await events.get(event.id))!.discordMessageId;
      expect(newId).toBeTruthy();
      expect(newId).not.toBe(oldId);

      // Passada seguinte: edita o id novo, não posta de novo para este evento.
      gateway.postEvent.mockClear();
      gateway.editEvent.mockClear();
      await embeds.syncOpenEvents();
      expect(gateway.editEvent).toHaveBeenCalledWith(newId, expect.anything());
      expect(gateway.editEvent).not.toHaveBeenCalledWith(oldId, expect.anything());
      expect(gateway.postEvent).not.toHaveBeenCalled();
    });
  });
});
