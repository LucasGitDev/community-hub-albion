import { describe, expect, it } from "vitest";
import { buildGameCommand, GAME_COMMANDS } from "./game-commands";

describe("comando do jogo (TASK-119, NJ4)", () => {
  it("monta /invite com o nick exato, na grafia guardada", () => {
    expect(buildGameCommand("invite", "Grafia Do Jogo")).toBe("/invite Grafia Do Jogo");
  });

  it("não deixa espaço nem quebra no fim, nem no começo", () => {
    expect(buildGameCommand("invite", "  Nick  \n")).toBe("/invite Nick");
    expect(buildGameCommand("invite", "Nick")).not.toMatch(/\s$/);
  });

  it("aceita nick de 16 letras sem cortar", () => {
    expect(buildGameCommand("invite", "ABCDEFGHIJKLMNOP")).toBe("/invite ABCDEFGHIJKLMNOP");
  });

  it("o catálogo tem só /invite por ora, e cada item é uma linha", () => {
    expect(GAME_COMMANDS.map((c) => c.label)).toEqual(["/invite"]);
  });

  it("recusa id fora do catálogo", () => {
    expect(() => buildGameCommand("nope" as never, "Nick")).toThrow("Comando do jogo desconhecido");
  });
});
