import { describe, expect, it } from "vitest";
import { brasiliaDayStart, guildLedgerPeriod, isCalendarDay, parseGuildLedgerQuery } from "./guild-ledger.js";

const EVENT = "11111111-2222-4333-8444-555555555555";
const PERSON = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("dia de Brasília (TASK-099)", () => {
  it("meia-noite de Brasília é 03:00 UTC (sem horário de verão desde 2019)", () => {
    expect(brasiliaDayStart("2026-03-10").toISOString()).toBe("2026-03-10T03:00:00.000Z");
  });

  it("o período vai de from inclusivo até o início do dia seguinte a to, exclusivo", () => {
    const period = guildLedgerPeriod({ from: "2026-03-10", to: "2026-03-10" });
    expect(period.from?.toISOString()).toBe("2026-03-10T03:00:00.000Z");
    expect(period.until?.toISOString()).toBe("2026-03-11T03:00:00.000Z");
  });

  it("vira o mês e o ano na conversão do último dia", () => {
    expect(guildLedgerPeriod({ to: "2026-12-31" }).until?.toISOString()).toBe("2027-01-01T03:00:00.000Z");
  });

  it("sem from/to, o lado fica aberto", () => {
    expect(guildLedgerPeriod({})).toEqual({ from: undefined, until: undefined });
  });

  it("virada do dia: 23:59:59 de Brasília fica no dia, 00:00:00 já é o dia seguinte", () => {
    const day = guildLedgerPeriod({ from: "2026-03-10", to: "2026-03-10" });
    const inDay = (instant: string) => {
      const t = Date.parse(instant);
      return t >= day.from!.getTime() && t < day.until!.getTime();
    };
    // 2026-03-10 23:59:59 em Brasília = 2026-03-11 02:59:59 UTC
    expect(inDay("2026-03-11T02:59:59.000Z")).toBe(true);
    // 2026-03-11 00:00:00 em Brasília = 2026-03-11 03:00:00 UTC
    expect(inDay("2026-03-11T03:00:00.000Z")).toBe(false);
    // 2026-03-10 00:00:00 em Brasília = 2026-03-10 03:00:00 UTC
    expect(inDay("2026-03-10T03:00:00.000Z")).toBe(true);
    // 2026-03-09 23:59:59 em Brasília = 2026-03-10 02:59:59 UTC
    expect(inDay("2026-03-10T02:59:59.000Z")).toBe(false);
  });

  it("isCalendarDay recusa data que não existe", () => {
    expect(isCalendarDay("2026-02-28")).toBe(true);
    expect(isCalendarDay("2026-02-30")).toBe(false);
    expect(isCalendarDay("2026-13-01")).toBe(false);
    expect(isCalendarDay("10/03/2026")).toBe(false);
  });
});

describe("parseGuildLedgerQuery (TASK-099)", () => {
  const ok = (query: Record<string, unknown>) => {
    const parsed = parseGuildLedgerQuery(query);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.query;
  };
  const error = (query: Record<string, unknown>) => {
    const parsed = parseGuildLedgerQuery(query);
    if (parsed.ok) throw new Error("esperava erro");
    return parsed.error;
  };

  it("sem filtro: moeda all, limite 50, sem cursor", () => {
    expect(ok({})).toEqual({ currency: "all", limit: 50 });
  });

  it("kind aceita um tipo ou vários (parâmetro repetido)", () => {
    expect(ok({ kind: "split_payout" }).kind).toEqual(["split_payout"]);
    expect(ok({ kind: ["split_payout", "withdrawal"] }).kind).toEqual(["split_payout", "withdrawal"]);
  });

  it("aceita os filtros válidos juntos", () => {
    const q = ok({ userId: PERSON, currency: "silver", from: "2026-03-01", to: "2026-03-31", eventId: EVENT, limit: "200" });
    expect(q).toMatchObject({ userId: PERSON, currency: "silver", from: "2026-03-01", to: "2026-03-31", eventId: EVENT, limit: 200 });
  });

  it("recusa, em português, cada filtro inválido (nunca ignora em silêncio)", () => {
    expect(error({ kind: "tipo_inventado" })).toContain("Tipo de lançamento inválido");
    expect(error({ currency: "dolar" })).toContain("Moeda inválida");
    expect(error({ userId: "nao-e-uuid" })).toContain("Pessoa inválido");
    expect(error({ eventId: "x" })).toContain("Evento inválido");
    expect(error({ from: "2026-02-30" })).toContain("data válida");
    expect(error({ from: "2026-03-10", to: "2026-03-09" })).toContain("depois da data final");
    expect(error({ limit: "0" })).toContain("1 a 200");
    expect(error({ limit: "201" })).toContain("1 a 200");
    expect(error({ limit: "abc" })).toContain("1 a 200");
    expect(error({ cursor: "lixo" })).toContain("Cursor do extrato inválido");
  });

  it("userId e eventId em maiúsculas são aceitos e saem em minúsculas (o evento é comparado como texto)", () => {
    const eventHex = "abcdef01-2345-4678-89ab-cdef01234567";
    const q = ok({ userId: PERSON.toUpperCase(), eventId: eventHex.toUpperCase() });
    expect(q).toMatchObject({ userId: PERSON, eventId: eventHex });
  });

  it("entryId (o lançamento aberto pelo link de estorno) aceita maiúsculas e recusa lixo", () => {
    const entry = "fedcba98-7654-4321-8abc-def012345678";
    expect(ok({ entryId: entry.toUpperCase() })).toMatchObject({ entryId: entry });
    expect(error({ entryId: "x" })).toContain("Lançamento inválido");
  });

  it("parâmetro desconhecido é erro, para um typo não devolver o extrato inteiro", () => {
    expect(error({ evento: EVENT })).toContain('Filtro desconhecido: "evento"');
  });

  it("valor repetido onde cabe um só é erro, não o primeiro da lista", () => {
    expect(error({ userId: [PERSON, PERSON] })).toContain("Pessoa inválido");
  });
});
