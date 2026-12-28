import { describe, expect, it, afterEach } from "vitest";
import { SIGNUPS_CLOSE_AFTER_START_ERROR, REOPEN_CLOSING_PASSED_ERROR, REOPEN_STARTED_ERROR } from "@albion-hub/shared";
import {
  brasiliaInputToIso,
  closingPassedWhileOpen,
  effectiveInstant,
  draftFromEvent,
  hasScheduleChange,
  isoToBrasiliaInput,
  needsReopenSchedule,
  reopenBlockers,
  scheduleBody,
  scheduleInputInvalid,
  scheduleOrderError,
} from "./schedule";

/** Fusos que o navegador pode ter. O horário de Brasília tem de dar o mesmo instante em todos. */
const ZONES = ["America/Sao_Paulo", "Asia/Tokyo", "America/New_York", "Pacific/Kiritimati", "UTC"];
const originalTz = process.env.TZ;
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe("fuso de Brasília (o navegador não desloca o horário)", () => {
  it("21:00 digitado é 00:00 UTC do dia seguinte, em qualquer fuso do navegador", () => {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      expect(brasiliaInputToIso("2026-12-28T21:00")).toBe("2026-12-29T00:00:00.000Z");
      expect(isoToBrasiliaInput("2026-12-29T00:00:00.000Z")).toBe("2026-12-28T21:00");
    }
  });

  it("o caminho antigo, `new Date` sem fuso, muda com o navegador: é o defeito que o helper evita", () => {
    process.env.TZ = "Asia/Tokyo";
    const tokyo = new Date("2026-12-28T21:00").toISOString();
    process.env.TZ = "America/Sao_Paulo";
    const saoPaulo = new Date("2026-12-28T21:00").toISOString();
    expect(tokyo).not.toBe(saoPaulo);
    // E o helper, nos mesmos dois fusos, não muda.
    expect(brasiliaInputToIso("2026-12-28T21:00")).toBe("2026-12-29T00:00:00.000Z");
  });

  it("ida e volta preserva o minuto que a pessoa digitou", () => {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      const iso = brasiliaInputToIso("2027-01-15T09:30");
      expect(isoToBrasiliaInput(iso!)).toBe("2027-01-15T09:30");
    }
  });
});

describe("conversão do campo", () => {
  it("vazio é sem horário (null) e texto que não é data é inválido (undefined)", () => {
    expect(brasiliaInputToIso("")).toBeNull();
    expect(brasiliaInputToIso("   ")).toBeNull();
    expect(brasiliaInputToIso("28/12/2026 21:00")).toBeUndefined();
    expect(scheduleInputInvalid({ startsAt: "28/12", signupsCloseAt: "" })).toBe(true);
    expect(scheduleInputInvalid({ startsAt: "", signupsCloseAt: "2026-12-28T21:00" })).toBe(false);
  });

  it("horário gravado com segundos aparece no minuto, sem segundos", () => {
    expect(isoToBrasiliaInput("2026-12-29T00:00:45.000Z")).toBe("2026-12-28T21:00");
    expect(isoToBrasiliaInput(null)).toBe("");
  });
});

describe("o que mudou (manda só o diff)", () => {
  const current = { startsAt: "2026-12-29T00:00:00.000Z", signupsCloseAt: "2026-12-28T23:00:00.000Z" };

  it("sem mudança não manda nada", () => {
    const body = scheduleBody(current, draftFromEvent(current));
    expect(body).toEqual({});
    expect(hasScheduleChange(body)).toBe(false);
  });

  it("muda só o início: o fechamento não entra no corpo", () => {
    const body = scheduleBody(current, { startsAt: "2026-12-28T22:30", signupsCloseAt: "2026-12-28T20:00" });
    expect(body).toEqual({ startsAt: "2026-12-29T01:30:00.000Z" });
  });

  it("limpar um campo manda null", () => {
    expect(scheduleBody(current, { startsAt: "", signupsCloseAt: "2026-12-28T20:00" })).toEqual({ startsAt: null });
    expect(scheduleBody(current, { startsAt: "2026-12-28T21:00", signupsCloseAt: "" })).toEqual({ signupsCloseAt: null });
  });

  it("gravado com segundos e sem mexer no minuto não é mudança", () => {
    const withSeconds = { startsAt: "2026-12-29T00:00:45.000Z", signupsCloseAt: null };
    expect(scheduleBody(withSeconds, { startsAt: "2026-12-28T21:00", signupsCloseAt: "" })).toEqual({});
  });

  it("texto inválido nunca entra no corpo", () => {
    expect(scheduleBody(current, { startsAt: "lixo", signupsCloseAt: "2026-12-28T20:00" })).toEqual({});
  });
});

describe("ordem entre fechamento e início", () => {
  it("fechamento depois do início é a frase da API", () => {
    expect(scheduleOrderError({ startsAt: "2026-12-28T21:00", signupsCloseAt: "2026-12-28T21:30" })).toBe(SIGNUPS_CLOSE_AFTER_START_ERROR);
  });

  it("igual ao início e antes dele passam, e sem os dois não há o que comparar", () => {
    expect(scheduleOrderError({ startsAt: "2026-12-28T21:00", signupsCloseAt: "2026-12-28T21:00" })).toBeNull();
    expect(scheduleOrderError({ startsAt: "2026-12-28T21:00", signupsCloseAt: "2026-12-28T20:00" })).toBeNull();
    expect(scheduleOrderError({ startsAt: "", signupsCloseAt: "2026-12-28T21:30" })).toBeNull();
  });
});

describe("quando avisa do fechamento passado", () => {
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  const past = { startsAt: "", signupsCloseAt: "2026-12-28T08:00" }; // 05:00 UTC, já passou
  const future = { startsAt: "", signupsCloseAt: "2026-12-28T20:00" };

  it("avisa com inscrição aberta e fechamento que já passou", () => {
    expect(closingPassedWhileOpen("open", past, now)).toBe(true);
  });

  it("não avisa em rascunho ou fechado (o agendador só fecha aberto), nem com fechamento futuro ou vazio", () => {
    expect(closingPassedWhileOpen("draft", past, now)).toBe(false);
    expect(closingPassedWhileOpen("closed", past, now)).toBe(false);
    expect(closingPassedWhileOpen("open", future, now)).toBe(false);
    expect(closingPassedWhileOpen("open", { startsAt: "", signupsCloseAt: "" }, now)).toBe(false);
  });
});

describe("instante efetivo: o gravado com segundos vale enquanto o texto não muda", () => {
  it("fechamento às 10:30:30 gravado não parece passado às 10:30:10 só porque o campo mostra 10:30", () => {
    const stored = "2027-01-15T13:30:30.000Z";
    const now = Date.parse("2027-01-15T13:30:10.000Z");
    const current = { startsAt: null, signupsCloseAt: stored };
    const draft = { startsAt: "", signupsCloseAt: isoToBrasiliaInput(stored) };
    expect(closingPassedWhileOpen("open", draft, now, current)).toBe(false);
    expect(reopenBlockers(draft, now, current).closingPassed).toBe(false);
    // Sem o gravado, a conta antiga (minuto truncado) diz que passou: é o defeito que este caminho evita.
    expect(reopenBlockers(draft, now).closingPassed).toBe(true);
  });

  it("texto digitado de novo vira o instante digitado, mesmo que o gravado tenha segundos", () => {
    const current = { startsAt: null, signupsCloseAt: "2027-01-15T13:30:30.000Z" };
    const now = Date.parse("2027-01-15T12:00:00.000Z");
    expect(effectiveInstant("2027-01-15T10:30", current.signupsCloseAt)).toBe("2027-01-15T13:30:30.000Z");
    expect(effectiveInstant("2027-01-15T10:31", current.signupsCloseAt)).toBe("2027-01-15T13:31:00.000Z");
    expect(reopenBlockers({ startsAt: "", signupsCloseAt: "2027-01-15T10:31" }, now, current).closingPassed).toBe(false);
  });
});

describe("quando a reabertura pede horário", () => {
  const now = Date.parse("2026-12-28T12:00:00.000Z");

  it("horário ainda válido: reabre direto, sem pedir nada", () => {
    const blockers = reopenBlockers({ startsAt: "2026-12-28T20:00", signupsCloseAt: "2026-12-28T19:00" }, now);
    expect(blockers).toEqual({ startedPassed: false, closingPassed: false });
    expect(needsReopenSchedule(blockers)).toBe(false);
  });

  it("início já passou: pede horário e a frase diz por quê", () => {
    const blockers = reopenBlockers({ startsAt: "2026-12-28T08:00", signupsCloseAt: "" }, now);
    expect(blockers.startedPassed).toBe(true);
    expect(needsReopenSchedule(blockers)).toBe(true);
    expect(REOPEN_STARTED_ERROR).toContain("já passou");
  });

  it("fechamento já passou: pede horário, e a frase da API é a mesma", () => {
    const blockers = reopenBlockers({ startsAt: "", signupsCloseAt: "2026-12-28T08:00" }, now);
    expect(blockers.closingPassed).toBe(true);
    expect(needsReopenSchedule(blockers)).toBe(true);
    expect(REOPEN_CLOSING_PASSED_ERROR).toContain("já passou");
  });

  it("o bloqueio olha o que está no formulário: resolver com 'sem horário' libera", () => {
    const stuck = { startsAt: "2026-12-28T08:00", signupsCloseAt: "" };
    expect(needsReopenSchedule(reopenBlockers(stuck, now))).toBe(true);
    expect(needsReopenSchedule(reopenBlockers({ ...stuck, startsAt: "" }, now))).toBe(false);
  });
});
