import { describe, expect, it } from "vitest";
import {
  CLEAR_LOOT_SPLIT_FILTERS,
  countActiveLootSplitFilters,
  daysAgoText,
  lootSplitFiltersFromUrl,
  lootSplitFiltersToQuery,
  pendingActionLabel,
  pendingReasonLabel,
  situationLabel,
  type LootSplitFilters,
} from "./loot-split-filters";

const EVENT = "abcdef01-2345-4678-89ab-cdef01234567";
const PERSON = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("filtros da página de levas na URL (TASK-103)", () => {
  it("URL vazia é a página sem filtro, e sem filtro a query também fica vazia", () => {
    expect(lootSplitFiltersFromUrl(new URLSearchParams())).toEqual(CLEAR_LOOT_SPLIT_FILTERS);
    expect(lootSplitFiltersToQuery(CLEAR_LOOT_SPLIT_FILTERS).toString()).toBe("");
  });

  it("ida e volta: filtro → URL → filtro devolve o mesmo filtro, com todos os campos", () => {
    const filters: LootSplitFilters = { event: EVENT, person: PERSON, from: "2026-03-01", to: "2026-03-31", situation: "paid_undone" };
    expect(lootSplitFiltersFromUrl(new URLSearchParams(lootSplitFiltersToQuery(filters).toString()))).toEqual(filters);
  });

  it("usa os nomes da API e deixa de fora o que é o padrão", () => {
    const query = lootSplitFiltersToQuery({ ...CLEAR_LOOT_SPLIT_FILTERS, event: EVENT, situation: "all" });
    expect(query.get("eventId")).toBe(EVENT);
    expect(query.has("situation")).toBe(false);
  });

  it("parâmetros da leva aberta nunca vão para a query, porque a API recusa o que não conhece", () => {
    const params = new URLSearchParams({ eventId: EVENT, leva: "x", levaEvento: EVENT });
    expect(lootSplitFiltersToQuery(lootSplitFiltersFromUrl(params)).toString()).toBe(`eventId=${EVENT}`);
  });

  it("situação ausente na URL é `all`", () => {
    expect(lootSplitFiltersFromUrl(new URLSearchParams()).situation).toBe("all");
  });
});

describe("contagem de filtros ativos", () => {
  it("período de início e fim conta como um só", () => {
    expect(countActiveLootSplitFilters({ ...CLEAR_LOOT_SPLIT_FILTERS, from: "2026-03-01", to: "2026-03-31" })).toBe(1);
  });

  it("evento, pessoa, período e situação somam, e a situação `all` não conta", () => {
    expect(countActiveLootSplitFilters({ event: EVENT, person: PERSON, from: "2026-03-01", to: null, situation: "pending" })).toBe(4);
    expect(countActiveLootSplitFilters({ ...CLEAR_LOOT_SPLIT_FILTERS, situation: "all" })).toBe(0);
  });
});

describe("rótulos", () => {
  it("situação e motivo/ação das pendências usam o texto da tela", () => {
    expect(situationLabel("pending")).toBe("Falta dividir");
    expect(situationLabel("reversed")).toBe("Estornada");
    expect(situationLabel("valor-de-outra-tela")).toBe("Todas");
    expect(pendingReasonLabel("no_split")).toBe("Sem split");
    expect(pendingReasonLabel("draft")).toBe("Rascunho não confirmado");
    expect(pendingActionLabel("no_split")).toBe("Dividir");
    expect(pendingActionLabel("draft")).toBe("Continuar rascunho");
  });
});

describe("há quanto tempo o evento foi finalizado", () => {
  it("no mesmo dia de Brasília é hoje, mesmo com diferença de horas", () => {
    expect(daysAgoText("2026-12-28T13:00:00Z", new Date("2026-12-28T15:00:00Z"))).toBe("hoje");
  });

  it("conta dias de calendário de Brasília, não 24 horas", () => {
    // 27/12 23:00 em Brasília (02:00 UTC do dia 28) contra 28/12 09:00 em Brasília: um dia, não zero.
    expect(daysAgoText("2026-12-28T02:00:00Z", new Date("2026-12-28T12:00:00Z"))).toBe("há 1 dia");
    expect(daysAgoText("2026-12-20T15:00:00Z", new Date("2026-12-28T15:00:00Z"))).toBe("há 8 dias");
  });

  it("data futura (relógio do navegador atrasado) não vira texto negativo", () => {
    expect(daysAgoText("2026-12-30T15:00:00Z", new Date("2026-12-28T15:00:00Z"))).toBe("hoje");
  });
});
