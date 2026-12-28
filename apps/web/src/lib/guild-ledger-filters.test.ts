import { describe, expect, it } from "vitest";
import { brasiliaToday, CLEAR_FILTERS, countActiveFilters, filtersFromUrl, filtersToQuery, periodShortcut, type LedgerFilters } from "./guild-ledger-filters";

const PERSON = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EVENT = "abcdef01-2345-4678-89ab-cdef01234567";

describe("filtros do extrato na URL (TASK-099)", () => {
  it("URL vazia é o extrato sem filtro, e sem filtro a URL também fica vazia", () => {
    expect(filtersFromUrl(new URLSearchParams())).toEqual(CLEAR_FILTERS);
    expect(filtersToQuery(CLEAR_FILTERS).toString()).toBe("");
  });

  it("ida e volta: filtro → URL → filtro devolve o mesmo filtro, com todos os campos", () => {
    const filters: LedgerFilters = {
      person: PERSON,
      kinds: ["split_payout", "withdrawal"],
      currency: "buffunfa",
      from: "2026-03-01",
      to: "2026-03-31",
      event: EVENT,
    };
    const query = filtersToQuery(filters);
    expect(filtersFromUrl(new URLSearchParams(query.toString()))).toEqual(filters);
  });

  it("usa os mesmos nomes da API e repete `kind` para vários tipos", () => {
    const query = filtersToQuery({ ...CLEAR_FILTERS, person: PERSON, kinds: ["split_payout", "withdrawal"], currency: "silver", from: "2026-03-01", to: "2026-03-02", event: EVENT });
    expect(query.getAll("kind")).toEqual(["split_payout", "withdrawal"]);
    expect(query.get("userId")).toBe(PERSON);
    expect(query.get("currency")).toBe("silver");
    expect(query.get("from")).toBe("2026-03-01");
    expect(query.get("to")).toBe("2026-03-02");
    expect(query.get("eventId")).toBe(EVENT);
  });

  it("moeda 'all' e campos vazios não entram na URL", () => {
    expect(filtersToQuery({ ...CLEAR_FILTERS, currency: "all", from: "" }).toString()).toBe("");
  });

  it("valor inválido na URL chega cru, para a API responder com a mensagem dela", () => {
    expect(filtersFromUrl(new URLSearchParams("currency=dolar")).currency).toBe("dolar");
    expect(filtersFromUrl(new URLSearchParams("from=2026-02-30")).from).toBe("2026-02-30");
  });
});

describe("contagem de filtros ativos (mostrada no botão de Filtros no celular)", () => {
  it("conta cada grupo uma vez: período de dois campos conta como um, tipos como um", () => {
    expect(countActiveFilters(CLEAR_FILTERS)).toBe(0);
    expect(countActiveFilters({ ...CLEAR_FILTERS, kinds: ["split_payout", "withdrawal"], from: "2026-03-01", to: "2026-03-02" })).toBe(2);
    expect(countActiveFilters({ ...CLEAR_FILTERS, person: PERSON, currency: "silver", event: EVENT, from: "2026-03-01" })).toBe(4);
    expect(countActiveFilters({ ...CLEAR_FILTERS, currency: "all" })).toBe(0);
  });
});

describe("atalhos de período em horário de Brasília (TASK-099)", () => {
  // 2026-03-10 23:30 em Brasília = 2026-03-11 02:30 UTC: ainda é dia 10 para a staff.
  const noiteDoDia10 = new Date("2026-03-11T02:30:00Z");
  // 2026-03-11 00:10 em Brasília = 2026-03-11 03:10 UTC: já é dia 11.
  const madrugadaDoDia11 = new Date("2026-03-11T03:10:00Z");

  it("hoje é o dia do calendário de Brasília, não o dia UTC", () => {
    expect(brasiliaToday(noiteDoDia10)).toBe("2026-03-10");
    expect(brasiliaToday(madrugadaDoDia11)).toBe("2026-03-11");
  });

  it("virada do dia: 23:59 de Brasília fecha o dia, 00:00 já abre o seguinte", () => {
    expect(brasiliaToday(new Date("2026-03-11T02:59:59Z"))).toBe("2026-03-10");
    expect(brasiliaToday(new Date("2026-03-11T03:00:00Z"))).toBe("2026-03-11");
  });

  it("Hoje é de hoje até hoje", () => {
    expect(periodShortcut("hoje", noiteDoDia10)).toEqual({ from: "2026-03-10", to: "2026-03-10" });
  });

  it("7 dias inclui hoje: são 7 dias de calendário, de hoje-6 até hoje", () => {
    expect(periodShortcut("7dias", noiteDoDia10)).toEqual({ from: "2026-03-04", to: "2026-03-10" });
  });

  it("30 dias inclui hoje e cruza mês e ano sem erro", () => {
    expect(periodShortcut("30dias", noiteDoDia10)).toEqual({ from: "2026-02-09", to: "2026-03-10" });
  });
});
