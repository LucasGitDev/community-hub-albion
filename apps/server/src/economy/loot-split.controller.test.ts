import { ForbiddenException } from "@nestjs/common";
import { defineAbilityFor, type EventDto, type LootSplitDto } from "@albion-hub/shared";
import { describe, expect, it, vi } from "vitest";
import type { AuthorizedRequest } from "../auth/authorize.js";
import type { EventsService } from "../events/events.service.js";
import { LootSplitController } from "./loot-split.controller.js";
import type { LootSplitService } from "./loot-split.service.js";

const EVENT = "11111111-1111-4111-8111-111111111111";
const SPLIT = "22222222-2222-4222-8222-222222222222";
const LINE = "33333333-3333-4333-8333-333333333333";
const ME = "44444444-4444-4444-8444-444444444444";

/**
 * Pago no jogo sem a capacidade (TASK-052.01, AC#6). Enquanto os papéis são o que está no banco,
 * nenhum deles divide sem poder marcar; o caso só existe com capacidades avulsas, então é aqui que se prova.
 */
function setup(capabilities: string[]) {
  const confirm = vi.fn().mockResolvedValue({ ok: true, split: { id: SPLIT } });
  const splits = { confirm, get: vi.fn().mockResolvedValue({ id: SPLIT, eventId: EVENT } as LootSplitDto) };
  const events = { get: vi.fn().mockResolvedValue({ id: EVENT, ownerUserId: ME } as EventDto) };
  const controller = new LootSplitController(splits as unknown as LootSplitService, events as unknown as EventsService);
  const auth = { user: { id: ME }, ability: defineAbilityFor({ id: ME, roles: ["member"], capabilities }) } as unknown as AuthorizedRequest["auth"];
  return { confirm, run: (body: unknown) => controller.confirm(EVENT, SPLIT, body, auth) };
}

describe("confirmar split sem poder marcar pago no jogo", () => {
  it("marcar alguém é 403 e nada é confirmado", async () => {
    const { run, confirm } = setup(["events:run"]);
    await expect(run({ paidInGameLineIds: [LINE] })).rejects.toThrow(ForbiddenException);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([{}, { paidInGameLineIds: [] }, undefined])("sem marcar ninguém (%j) confirma, e nem a taxa e a sobra entram pagas", async (body) => {
    const { run, confirm } = setup(["events:run"]);
    await run(body);
    expect(confirm).toHaveBeenCalledWith(expect.anything(), SPLIT, ME, undefined);
  });

  it("com a capacidade nada muda: a lista segue, mesmo vazia (SP3)", async () => {
    const { run, confirm } = setup(["events:run", "splits:paid-in-game"]);
    await run({});
    await run({ paidInGameLineIds: [LINE] });
    expect(confirm.mock.calls.map((c) => c[3])).toEqual([[], [LINE]]);
  });
});

/**
 * Prévia do estorno (TASK-052.02, item 10): `splits:manage` dá o estorno, mas o saldo de quem perde é de
 * `wallets:view`. Sem ela, a prévia sai sem saldo, e a tela segue funcionando.
 */
describe("prévia do estorno sem wallets:view", () => {
  function previewSetup(capabilities: string[]) {
    const reversalPreview = vi.fn().mockResolvedValue({ ok: true, preview: { people: [], totalCreditSilver: "0", totalPaidInGameSilver: "0" } });
    const splits = { reversalPreview, get: vi.fn().mockResolvedValue({ id: SPLIT, eventId: EVENT } as LootSplitDto) };
    const events = { get: vi.fn().mockResolvedValue({ id: EVENT, ownerUserId: ME } as EventDto) };
    const controller = new LootSplitController(splits as unknown as LootSplitService, events as unknown as EventsService);
    const auth = { user: { id: ME }, ability: defineAbilityFor({ id: ME, roles: ["member"], capabilities }) } as unknown as AuthorizedRequest["auth"];
    const res = { setHeader: vi.fn() } as never;
    return { reversalPreview, run: () => controller.reversalPreview(EVENT, SPLIT, auth, res) };
  }

  it("splits:manage sem wallets:view recebe a prévia sem saldo", async () => {
    const { reversalPreview, run } = previewSetup(["splits:manage"]);
    await run();
    expect(reversalPreview).toHaveBeenCalledWith(expect.anything(), SPLIT, false);
  });

  it("withdrawals:open sozinho (lê qualquer saldo) não recebe o saldo de todos na prévia", async () => {
    const { reversalPreview, run } = previewSetup(["splits:manage", "withdrawals:open"]);
    await run();
    expect(reversalPreview).toHaveBeenCalledWith(expect.anything(), SPLIT, false);
  });

  it("com wallets:view a prévia traz o saldo", async () => {
    const { reversalPreview, run } = previewSetup(["splits:manage", "wallets:view"]);
    await run();
    expect(reversalPreview).toHaveBeenCalledWith(expect.anything(), SPLIT, true);
  });
});

