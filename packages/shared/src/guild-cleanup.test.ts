import { describe, expect, it } from "vitest";
import { assessGuildCleanup, guildCleanupAbsentLimit, guildCleanupNote, nextGuildCleanupRun } from "./guild-cleanup.js";

describe("disjuntor da limpeza diária (TASK-049, AC#5)", () => {
  it("recusa a passada quando o Discord devolve zero membros", () => {
    const verdict = assessGuildCleanup({ presentCount: 0, knownCount: 30, absentCount: 30 });
    expect(verdict).toEqual({ ok: false, reason: expect.stringContaining("zero membros") });
  });

  it("recusa quando ausentes demais sumiriam de uma vez (resposta parcial)", () => {
    // 30 contas conhecidas, o Discord devolveu 2: 28 ausentes contra um limite de 15.
    const verdict = assessGuildCleanup({ presentCount: 2, knownCount: 30, absentCount: 28 });
    expect(verdict.ok).toBe(false);
  });

  it("deixa passar uma limpeza de tamanho normal", () => {
    expect(assessGuildCleanup({ presentCount: 28, knownCount: 30, absentCount: 2 })).toEqual({ ok: true });
  });

  it("não trava comunidade pequena: o piso vale mais que a proporção", () => {
    expect(guildCleanupAbsentLimit(4)).toBe(5);
    expect(assessGuildCleanup({ presentCount: 1, knownCount: 4, absentCount: 3 })).toEqual({ ok: true });
  });

  it("banco sem nenhuma conta não é anomalia", () => {
    expect(assessGuildCleanup({ presentCount: 0, knownCount: 0, absentCount: 0 })).toEqual({ ok: true });
  });
});

/** Brasília é UTC-3 (sem horário de verão desde 2019): 4h de Brasília é 07:00Z. Instantes em UTC, para o teste não depender do TZ do processo. */
describe("agenda da limpeza: 4h de Brasília (TASK-102, AC#6)", () => {
  it("de madrugada do mesmo dia quando ainda não passou das 4h de Brasília", () => {
    // 01:30 em Brasília de 17/09
    expect(nextGuildCleanupRun(new Date("2026-09-17T04:30:00Z"))).toEqual(new Date("2026-09-17T07:00:00Z"));
  });

  it("empurra para o dia seguinte quando o horário já passou", () => {
    expect(nextGuildCleanupRun(new Date("2026-09-17T07:00:00Z"))).toEqual(new Date("2026-09-18T07:00:00Z"));
    // 05:00 em Brasília de 17/09
    expect(nextGuildCleanupRun(new Date("2026-09-17T08:00:00Z"))).toEqual(new Date("2026-09-18T07:00:00Z"));
  });

  it("um segundo antes das 4h ainda é o mesmo dia; o instante exato já é o seguinte", () => {
    expect(nextGuildCleanupRun(new Date("2026-09-17T06:59:59Z"))).toEqual(new Date("2026-09-17T07:00:00Z"));
    expect(nextGuildCleanupRun(new Date("2026-09-17T07:00:00Z"))).toEqual(new Date("2026-09-18T07:00:00Z"));
  });

  it("atravessa a virada do mês e do ano, no relógio de Brasília", () => {
    // 23:59 de 30/09 em Brasília = 02:59Z de 01/10
    expect(nextGuildCleanupRun(new Date("2026-10-01T02:59:00Z"))).toEqual(new Date("2026-10-01T07:00:00Z"));
    expect(nextGuildCleanupRun(new Date("2026-12-31T23:30:00Z"))).toEqual(new Date("2027-01-01T07:00:00Z"));
  });

  it("o dia civil é o de Brasília, não o de UTC: 22h de Brasília já é o dia seguinte em UTC", () => {
    // 22:00 de 17/09 em Brasília = 01:00Z de 18/09; a próxima limpeza é 04:00 de 18/09 em Brasília
    expect(nextGuildCleanupRun(new Date("2026-09-18T01:00:00Z"))).toEqual(new Date("2026-09-18T07:00:00Z"));
  });

  it("o mesmo instante dá o mesmo resultado em qualquer fuso do processo (TZ=UTC, São Paulo, Tóquio)", () => {
    // Sem nenhuma dependência de hora local: o resultado é um instante fixo.
    const cases: [string, string][] = [
      ["2026-09-17T04:30:00Z", "2026-09-17T07:00:00Z"],
      ["2026-09-17T07:00:00Z", "2026-09-18T07:00:00Z"],
      ["2026-03-15T12:00:00Z", "2026-03-16T07:00:00Z"],
    ];
    for (const [from, expected] of cases) expect(nextGuildCleanupRun(new Date(from)).toISOString()).toBe(expected.replace("Z", ".000Z"));
  });
});

describe("nota de autoria (segurança: o job age sem usuário logado)", () => {
  it("diz que foi a limpeza automática e que o dinheiro não foi tocado", () => {
    const note = guildCleanupNote(2, ["staff"]);
    expect(note).toContain("Limpeza automática");
    expect(note).toContain("Sessões derrubadas: 2");
    expect(note).toContain("Papéis removidos: staff");
    expect(note).toContain("Saldo, extrato e saques não foram tocados");
  });

  it("sem papéis, diz nenhum", () => {
    expect(guildCleanupNote(0, [])).toContain("Papéis removidos: nenhum");
  });
});
