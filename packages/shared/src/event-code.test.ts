import { describe, expect, it } from "vitest";
import {
  EVENT_CODE_DENYLIST,
  EVENT_CODE_DIGITS,
  EVENT_CODE_LETTERS,
  EVENT_CODE_PATTERN,
  EVENT_CODE_SPACE,
  eventCodeFromIndex,
  formatEventCode,
  parseEventCode,
} from "./event-code.js";

describe("código do evento (TASK-061)", () => {
  it("o alfabeto não tem caracteres ambíguos entre si (AC#2)", () => {
    expect(`${EVENT_CODE_LETTERS}${EVENT_CODE_DIGITS}`).not.toMatch(/[01ILOBSZ]/);
  });

  it("cada índice do espaço dá um código diferente e no formato letra-número-letra-número", () => {
    const format = new RegExp(EVENT_CODE_PATTERN);
    const codes = Array.from({ length: EVENT_CODE_SPACE }, (_, i) => eventCodeFromIndex(i));
    expect(EVENT_CODE_SPACE).toBe(25_600);
    expect(new Set(codes).size).toBe(EVENT_CODE_SPACE);
    expect(codes.every((code) => format.test(code))).toBe(true);
  });

  it("recusa índice fora do espaço", () => {
    for (const index of [-1, EVENT_CODE_SPACE, 1.5]) expect(() => eventCodeFromIndex(index)).toThrow(RangeError);
  });

  it("a lista proibida só tem códigos que o formato geraria", () => {
    for (const code of EVENT_CODE_DENYLIST) expect(parseEventCode(code)).toBe(code);
  });

  it("aceita com e sem #, em qualquer caixa e com espaço em volta (AC#5)", () => {
    for (const input of ["A7K2", "#A7K2", "a7k2", "  #a7K2  "]) expect(parseEventCode(input)).toBe("A7K2");
  });

  it("não trata como código o que não tem o formato", () => {
    for (const input of ["", "#", "A7K", "A7K22", "##A7K2", "7AK2", "A0K2", "O7K2", "ZvZ das 21h"]) expect(parseEventCode(input)).toBeNull();
  });

  it("o # é só apresentação", () => {
    expect(formatEventCode("A7K2")).toBe("#A7K2");
  });
});
