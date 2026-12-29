import { CAPABILITY_SETS } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import {
  applySet,
  clearAll,
  dependentsOf,
  diffSets,
  listLabels,
  needsDivider,
  normalizeQuery,
  requiredClosure,
  searchPeople,
  turnOff,
  turnOn,
} from "./access";

describe("rascunho da tela Acessos (TASK-052.03)", () => {
  it("marcar uma capacidade marca junto o que ela exige, e diz o que entrou além dela (AC1)", () => {
    const { next, added } = turnOn(new Set(), "withdrawals:open");
    expect(added).toEqual(["members:view"]);
    expect([...next].sort()).toEqual(["members:view", "withdrawals:open"]);
  });

  it("marcar sem exigência não acrescenta nada", () => {
    expect(turnOn(new Set(), "wallets:view").added).toEqual([]);
  });

  it("desmarcar a exigida tira junto quem depende dela, e diz o que saiu", () => {
    const selected = new Set(["members:view", "members:edit", "bans:manage", "blacklist:manage"]);
    const { next, removed } = turnOff(selected, "members:view");
    expect(removed.sort()).toEqual(["bans:manage", "members:edit"]);
    expect([...next]).toEqual(["blacklist:manage"]);
  });

  it("dependência é transitiva: quem exige quem exige outro sai na cascata", () => {
    expect(dependentsOf("members:view")).toEqual(expect.arrayContaining(["members:edit", "bans:manage", "withdrawals:open", "requests:review", "referrals:view", "referrals:reverse"]));
    expect(requiredClosure("referrals:reverse")).toEqual(["members:view"]);
  });

  it("aplicar um conjunto soma e não desmarca o que já estava marcado (AC2)", () => {
    const base = new Set(["wallets:view"]);
    const next = applySet(base, CAPABILITY_SETS.caller);
    expect([...next].sort()).toEqual(["events:run", "splits:paid-in-game", "wallets:view"].sort());
  });

  it("limpar esvazia o rascunho", () => {
    expect(clearAll().size).toBe(0);
  });

  it("o que o salvar vai fazer: entra e sai, na ordem do catálogo", () => {
    const diff = diffSets(["events:run", "wallets:view"], new Set(["wallets:view", "bans:manage"]));
    expect(diff.enter).toEqual(["bans:manage"]);
    expect(diff.leave).toEqual(["events:run"]);
  });

  it("pago no jogo sem quem divide avisa; com quem divide não avisa (nota da task)", () => {
    expect(needsDivider(new Set(["splits:paid-in-game"]))).toBe(true);
    expect(needsDivider(new Set(["splits:paid-in-game", "splits:manage"]))).toBe(false);
    expect(needsDivider(new Set(["splits:paid-in-game", "events:run"]))).toBe(false);
    expect(needsDivider(new Set(["wallets:view"]))).toBe(false);
  });
});

describe("busca e textos", () => {
  const people = [
    { id: "1", gameNick: "Joana", displayName: null, discordUsername: "joana_d" },
    { id: "2", gameNick: null, displayName: "João Silva", discordUsername: "jsilva" },
    { id: "3", gameNick: null, displayName: null, discordUsername: "kestrel" },
  ];

  it("acha por nick do jogo, nome exibido ou usuário do Discord, sem acento e sem caixa", () => {
    expect(searchPeople(people, "JOANA").map((p) => p.id)).toEqual(["1"]);
    expect(searchPeople(people, "joao").map((p) => p.id)).toEqual(["2"]);
    expect(searchPeople(people, "kest").map((p) => p.id)).toEqual(["3"]);
  });

  it("busca vazia devolve todos; busca sem resultado devolve vazio", () => {
    expect(searchPeople(people, "   ")).toHaveLength(3);
    expect(searchPeople(people, "zzz")).toEqual([]);
  });

  it("normaliza acento", () => {
    expect(normalizeQuery("Ação")).toBe("acao");
  });

  it("lista de rótulos com 'e' antes do último", () => {
    expect(listLabels(["members:view"])).toBe("Ver membros");
    expect(listLabels(["members:view", "bans:manage"])).toBe("Ver membros e Banir membros");
    expect(listLabels(["members:view", "bans:manage", "members:edit"])).toBe("Ver membros, Banir membros e Editar membros");
  });
});
