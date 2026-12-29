import { attendancePrizeNotice, eventJoinButtonId } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import { buildEventEmbed, type EventEmbedInput, type EventEmbedRole } from "./event-embed.js";

/**
 * Prêmio em Buffunfa por role no embed de inscrição (TASK-090, ME2): o valor vai junto do nome da role
 * quando paga mais que zero, a condição de 90% aparece uma vez por evento, e cancelado não mostra nada.
 */

const EVENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TANK = "11111111-1111-4111-8111-111111111111";
const HEALER = "22222222-2222-4222-8222-222222222222";
const NOTICE = "Prêmio em Buffunfa: precisa de 90% de presença na call.";

const role = (over: Partial<EventEmbedRole> & Pick<EventEmbedRole, "slotId" | "name" | "slots">): EventEmbedRole => ({
  description: null,
  confirmed: [],
  waitlist: [],
  buffunfaValue: 0n,
  ...over,
});

const input = (over: Partial<EventEmbedInput> = {}): EventEmbedInput => ({
  eventId: EVENT,
  code: "A7K2",
  name: "Roads das 21h",
  description: null,
  templateName: "Roads",
  status: "open",
  startsAt: new Date("2026-10-01T23:00:00.000Z"),
  roles: [role({ slotId: TANK, name: "Tank", slots: 1, buffunfaValue: 40n }), role({ slotId: HEALER, name: "Healer", slots: 2, buffunfaValue: 0n })],
  ...over,
});

const fieldNames = (view: ReturnType<typeof buildEventEmbed>) => view.fields.map((f) => f.name);
const evento = (view: ReturnType<typeof buildEventEmbed>) => view.fields.find((f) => f.name === "Evento")!.value;
const everyText = (view: ReturnType<typeof buildEventEmbed>) => JSON.stringify(view.fields);

describe("prêmio por role no embed (TASK-090, ME2)", () => {
  it("com prêmio: a role que paga mostra o valor junto do nome, e a condição de 90% aparece uma vez", () => {
    const view = buildEventEmbed(input());
    expect(fieldNames(view)).toContain("Tank (0/1) · prêmio 40 BUF");
    // Role com zero não ganha sufixo nenhum.
    expect(fieldNames(view)).toContain("Healer (0/2)");
    expect(evento(view).split(NOTICE).length - 1).toBe(1);
    expect(evento(view)).toContain(NOTICE);
  });

  it("misto: só a role que paga aparece com valor, e a condição vale para o evento inteiro", () => {
    const view = buildEventEmbed(input({ roles: [role({ slotId: TANK, name: "Tank", slots: 1, buffunfaValue: 25n }), role({ slotId: HEALER, name: "Healer", slots: 2 })] }));
    expect(fieldNames(view).filter((n) => n.includes("BUF"))).toEqual(["Tank (0/1) · prêmio 25 BUF"]);
    expect(evento(view)).toContain(NOTICE);
  });

  it("zero em todas: nenhum prêmio e nenhuma linha de condição", () => {
    const view = buildEventEmbed(input({ roles: [role({ slotId: TANK, name: "Tank", slots: 1 }), role({ slotId: HEALER, name: "Healer", slots: 2 })] }));
    expect(everyText(view)).not.toContain("BUF");
    expect(everyText(view)).not.toContain("Prêmio em Buffunfa");
  });

  it("corta o nome da role e nunca o prêmio, respeitando o limite de 256 do nome do campo", () => {
    const view = buildEventEmbed(input({ roles: [role({ slotId: TANK, name: "x".repeat(300), slots: 1, buffunfaValue: 40n })] }));
    const name = fieldNames(view)[1]!;
    expect(name.length).toBeLessThanOrEqual(256);
    expect(name.endsWith("… (0/1) · prêmio 40 BUF")).toBe(true);
  });

  it("o rótulo do botão não muda: o prêmio fica no campo, não no controle", () => {
    const view = buildEventEmbed(input());
    expect(view.buttons[0]).toMatchObject({ customId: eventJoinButtonId(TANK), label: "Tank (1/1)" });
  });

  it("cancelado não mostra prêmio nem a condição, mesmo com valor gravado", () => {
    const view = buildEventEmbed(input({ status: "cancelled", cancelReason: "chuva" }));
    expect(everyText(view)).not.toContain("BUF");
    expect(everyText(view)).not.toContain("Prêmio em Buffunfa");
  });

  it("a condição de presença usa o mesmo texto que o painel", () => {
    expect(attendancePrizeNotice()).toBe(NOTICE);
  });

  it("com 30 roles (o máximo do template) e prêmio em todas, o embed não passa de 25 campos e não perde role", () => {
    const roles = Array.from({ length: 30 }, (_, i) =>
      role({ slotId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name: `R${i + 1}`, slots: 2, description: "Faz algo", buffunfaValue: 10n, waitlist: [] }),
    );
    const view = buildEventEmbed(input({ roles }));
    expect(view.fields.length).toBeLessThanOrEqual(25);
    const all = everyText(view);
    for (const r of roles) expect(all).toContain(`${r.name} (0/2)`);
  });
});
