import { describe, expect, it } from "vitest";
import { contarFiltros, filtrosDaUrl, filtrosParaQuery, LIMPO, periodoAtalho, brasiliaHoje, type FiltrosExtrato } from "./guild-ledger-filters";

const PESSOA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EVENTO = "abcdef01-2345-4678-89ab-cdef01234567";

describe("filtros do extrato na URL (TASK-099)", () => {
  it("URL vazia é o extrato sem filtro, e sem filtro a URL também fica vazia", () => {
    expect(filtrosDaUrl(new URLSearchParams())).toEqual(LIMPO);
    expect(filtrosParaQuery(LIMPO).toString()).toBe("");
  });

  it("ida e volta: filtro → URL → filtro devolve o mesmo filtro, com todos os campos", () => {
    const filtros: FiltrosExtrato = {
      pessoa: PESSOA,
      tipos: ["split_payout", "withdrawal"],
      moeda: "buffunfa",
      de: "2026-03-01",
      ate: "2026-03-31",
      evento: EVENTO,
    };
    const query = filtrosParaQuery(filtros);
    expect(filtrosDaUrl(new URLSearchParams(query.toString()))).toEqual(filtros);
  });

  it("usa os mesmos nomes da API e repete `kind` para vários tipos", () => {
    const query = filtrosParaQuery({ ...LIMPO, pessoa: PESSOA, tipos: ["split_payout", "withdrawal"], moeda: "silver", de: "2026-03-01", ate: "2026-03-02", evento: EVENTO });
    expect(query.getAll("kind")).toEqual(["split_payout", "withdrawal"]);
    expect(query.get("userId")).toBe(PESSOA);
    expect(query.get("currency")).toBe("silver");
    expect(query.get("from")).toBe("2026-03-01");
    expect(query.get("to")).toBe("2026-03-02");
    expect(query.get("eventId")).toBe(EVENTO);
  });

  it("moeda 'all' e campos vazios não entram na URL", () => {
    expect(filtrosParaQuery({ ...LIMPO, moeda: "all", de: "" }).toString()).toBe("");
  });

  it("valor inválido na URL chega cru, para a API responder com a mensagem dela", () => {
    expect(filtrosDaUrl(new URLSearchParams("currency=dolar")).moeda).toBe("dolar");
    expect(filtrosDaUrl(new URLSearchParams("from=2026-02-30")).de).toBe("2026-02-30");
  });
});

describe("contagem de filtros ativos (mostrada no botão de Filtros no celular)", () => {
  it("conta cada grupo uma vez: período de dois campos conta como um, tipos como um", () => {
    expect(contarFiltros(LIMPO)).toBe(0);
    expect(contarFiltros({ ...LIMPO, tipos: ["split_payout", "withdrawal"], de: "2026-03-01", ate: "2026-03-02" })).toBe(2);
    expect(contarFiltros({ ...LIMPO, pessoa: PESSOA, moeda: "silver", evento: EVENTO, de: "2026-03-01" })).toBe(4);
    expect(contarFiltros({ ...LIMPO, moeda: "all" })).toBe(0);
  });
});

describe("atalhos de período em horário de Brasília (TASK-099)", () => {
  // 2026-03-10 23:30 em Brasília = 2026-03-11 02:30 UTC: ainda é dia 10 para a staff.
  const noiteDoDia10 = new Date("2026-03-11T02:30:00Z");
  // 2026-03-11 00:10 em Brasília = 2026-03-11 03:10 UTC: já é dia 11.
  const madrugadaDoDia11 = new Date("2026-03-11T03:10:00Z");

  it("hoje é o dia do calendário de Brasília, não o dia UTC", () => {
    expect(brasiliaHoje(noiteDoDia10)).toBe("2026-03-10");
    expect(brasiliaHoje(madrugadaDoDia11)).toBe("2026-03-11");
  });

  it("virada do dia: 23:59 de Brasília fecha o dia, 00:00 já abre o seguinte", () => {
    expect(brasiliaHoje(new Date("2026-03-11T02:59:59Z"))).toBe("2026-03-10");
    expect(brasiliaHoje(new Date("2026-03-11T03:00:00Z"))).toBe("2026-03-11");
  });

  it("Hoje é de hoje até hoje", () => {
    expect(periodoAtalho("hoje", noiteDoDia10)).toEqual({ de: "2026-03-10", ate: "2026-03-10" });
  });

  it("7 dias inclui hoje: são 7 dias de calendário, de hoje-6 até hoje", () => {
    expect(periodoAtalho("7dias", noiteDoDia10)).toEqual({ de: "2026-03-04", ate: "2026-03-10" });
  });

  it("30 dias inclui hoje e cruza mês e ano sem erro", () => {
    expect(periodoAtalho("30dias", noiteDoDia10)).toEqual({ de: "2026-02-09", ate: "2026-03-10" });
    expect(periodoAtalho("30dias", new Date("2027-01-05T15:00:00Z"))).toEqual({ de: "2026-12-07", ate: "2027-01-05" });
  });
});
