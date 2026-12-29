import { describe, expect, it } from "vitest";
import { ATTENDANCE_MIN_PRESENCE_BP, attendancePrizeNotice, roleBuffunfaEditable, roleBuffunfaFrozenError } from "./event-attendance.js";
import type { EventStatus } from "./events.js";

/**
 * Prêmio em Buffunfa por role (TASK-090, ME1 e ME2 do doc-005): muda em qualquer estado aceito até a
 * Buffunfa ser paga. Cancelado e arquivado recusam. O número de 90% sai da constante de presença.
 */
describe("prêmio por role por estado (TASK-090)", () => {
  const accepted: EventStatus[] = ["draft", "open", "closed", "running", "finished"];
  const refused: EventStatus[] = ["cancelled", "archived"];

  it.each(accepted)("aceita mudança em %s", (status) => {
    expect(roleBuffunfaEditable(status)).toBe(true);
  });

  it.each(refused)("recusa mudança em %s", (status) => {
    expect(roleBuffunfaEditable(status)).toBe(false);
  });

  it("a frase do 409 diz o estado e que o prêmio não muda mais", () => {
    expect(roleBuffunfaFrozenError("cancelled")).toBe("O evento está cancelado: o prêmio por role não muda mais.");
    expect(roleBuffunfaFrozenError("archived")).toBe("O evento está arquivado: o prêmio por role não muda mais.");
  });

  it("a condição de presença usa o corte da constante, não um 90 escrito à mão", () => {
    expect(ATTENDANCE_MIN_PRESENCE_BP).toBe(9000);
    expect(attendancePrizeNotice()).toBe("Prêmio em Buffunfa: precisa de 90% de presença na call.");
  });
});
