import { describe, expect, it } from "vitest";
import { toMessagePayload } from "../bot/embed-message.js";
import { MAX_MESSAGE_BUTTONS } from "./embed-view.js";
import { buildEventEmbed, type EventEmbedInput, type EventEmbedRole, eventPageUrl } from "./event-embed.js";

/**
 * Botão "Abrir no painel" e título com link na mensagem do evento (TASK-110, AC#2). O limite é de 25
 * botões do Discord: se as roles e o "Sair" já ocupam tudo, o botão não entra, mas o título leva o link.
 */

const EVENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TANK = "11111111-1111-4111-8111-111111111111";
const HEALER = "22222222-2222-4222-8222-222222222222";
const PAGE = `https://painel.exemplo.com/eventos/${EVENT}`;

const role = (over: Partial<EventEmbedRole> & Pick<EventEmbedRole, "slotId" | "name">): EventEmbedRole => ({
  description: null,
  slots: 1,
  confirmed: [],
  waitlist: [],
  buffunfaValue: 0n,
  ...over,
});

const manyRoles = (count: number): EventEmbedRole[] => Array.from({ length: count }, (_, i) => role({ slotId: `slot-${i}`, name: `Role ${i}` }));

const input = (over: Partial<EventEmbedInput> = {}): EventEmbedInput => ({
  eventId: EVENT,
  code: "A7K2",
  name: "Roads das 21h",
  description: null,
  templateName: "Roads",
  status: "open",
  startsAt: new Date("2026-10-01T23:00:00.000Z"),
  roles: [role({ slotId: TANK, name: "Tank" }), role({ slotId: HEALER, name: "Healer", slots: 2 })],
  pageUrl: PAGE,
  ...over,
});

const linkButtons = (view: ReturnType<typeof buildEventEmbed>) => view.buttons.filter((b) => b.url !== undefined);

describe("página do evento na mensagem do Discord (TASK-110, AC#2)", () => {
  it("só entra com PUBLIC_URL em https; sem ela, ou com http, o endereço é null", () => {
    expect(eventPageUrl("https://painel.exemplo.com", EVENT)).toBe(PAGE);
    expect(eventPageUrl("https://painel.exemplo.com/", EVENT)).toBe(PAGE);
    expect(eventPageUrl("http://localhost:3000", EVENT)).toBeNull();
    expect(eventPageUrl("", EVENT)).toBeNull();
    expect(eventPageUrl(null, EVENT)).toBeNull();
    expect(eventPageUrl(undefined, EVENT)).toBeNull();
  });

  it("com 1 role: as roles e o Sair vêm antes, o botão de link é o último, e o título leva o link", () => {
    const view = buildEventEmbed(input({ roles: [role({ slotId: TANK, name: "Tank" })] }));
    expect(view.titleUrl).toBe(PAGE);
    expect(view.buttons).toHaveLength(3);
    expect(view.buttons[0]).toMatchObject({ customId: expect.stringContaining(TANK) });
    expect(view.buttons[1]).toMatchObject({ label: "Sair", style: "danger" });
    expect(view.buttons[2]).toEqual({ url: PAGE, label: "Abrir no painel" });
  });

  it("com 23 roles o botão ainda cabe e fica por último (23 + Sair + link = 25)", () => {
    const view = buildEventEmbed(input({ roles: manyRoles(23) }));
    expect(view.buttons).toHaveLength(MAX_MESSAGE_BUTTONS);
    expect(linkButtons(view)).toHaveLength(1);
    expect(view.buttons.at(-1)).toEqual({ url: PAGE, label: "Abrir no painel" });
  });

  it("com 24 roles o botão de link não entra (24 + Sair já são 25), mas o título continua com o link", () => {
    const view = buildEventEmbed(input({ roles: manyRoles(24) }));
    expect(view.buttons).toHaveLength(MAX_MESSAGE_BUTTONS);
    expect(linkButtons(view)).toHaveLength(0);
    expect(view.titleUrl).toBe(PAGE);
  });

  it("cancelado e arquivado não têm botão de ação, mas o link aparece sozinho", () => {
    const cancelled = buildEventEmbed(input({ status: "cancelled", cancelReason: "sem gente" }));
    expect(cancelled.buttons).toEqual([{ url: PAGE, label: "Abrir no painel" }]);
    expect(cancelled.titleUrl).toBe(PAGE);
    const archived = buildEventEmbed(input({ status: "archived" }));
    expect(archived.buttons).toEqual([{ url: PAGE, label: "Abrir no painel" }]);
  });

  it("finalizado mantém as roles e o Sair desligados, e o link fica por último", () => {
    const view = buildEventEmbed(input({ status: "finished" }));
    expect(view.buttons.at(-1)).toEqual({ url: PAGE, label: "Abrir no painel" });
    expect(view.buttons.slice(0, -1).every((b) => b.disabled === true)).toBe(true);
  });

  it("sem link (PUBLIC_URL ausente ou http) a mensagem sai exatamente como antes", () => {
    const without = buildEventEmbed(input({ pageUrl: null }));
    const insecure = buildEventEmbed(input({ pageUrl: eventPageUrl("http://localhost:3000", EVENT) }));
    const base = buildEventEmbed(input({ pageUrl: undefined }));
    expect(without).toEqual(base);
    expect(insecure).toEqual(base);
    expect(without.titleUrl).toBeUndefined();
    expect(linkButtons(without)).toHaveLength(0);
  });

  it("o payload do Discord leva o link como botão de link (estilo 5, sem custom_id) e o título com url", () => {
    const payload = toMessagePayload(buildEventEmbed(input({ roles: [role({ slotId: TANK, name: "Tank" })] })));
    expect(payload.embeds[0]).toMatchObject({ url: PAGE });
    const all = payload.components.flatMap((row) => row.components);
    expect(all).toHaveLength(3);
    expect(all.at(-1)).toEqual({ type: 2, style: 5, label: "Abrir no painel", url: PAGE });
  });

  it("o payload nunca passa de 25 botões, com ou sem link", () => {
    for (const count of [1, 23, 24, 30]) {
      const payload = toMessagePayload(buildEventEmbed(input({ roles: manyRoles(count) })));
      expect(payload.components.flatMap((row) => row.components).length).toBeLessThanOrEqual(MAX_MESSAGE_BUTTONS);
    }
  });
});
