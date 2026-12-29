import { describe, expect, it } from "vitest";
import { CAFFEINATE_PATH, keepAwake, keepAwakeCommand } from "./keep-awake.mjs";

describe("keepAwakeCommand (TASK-105)", () => {
  it("no macOS, com o binário, prende o sono ocioso até o pid do gate sair", () => {
    expect(keepAwakeCommand({ platform: "darwin", pid: 4242, binaryExists: true })).toEqual({
      command: CAFFEINATE_PATH,
      args: ["-i", "-w", "4242"],
    });
  });

  it("no macOS sem o binário não faz nada", () => {
    expect(keepAwakeCommand({ platform: "darwin", pid: 4242, binaryExists: false })).toBeNull();
  });

  it("no Linux não faz nada, mesmo com o binário presente", () => {
    expect(keepAwakeCommand({ platform: "linux", pid: 4242, binaryExists: true })).toBeNull();
  });

  it("keepAwake fora do macOS devolve false sem iniciar processo", () => {
    expect(keepAwake({ platform: "linux", pid: 4242 })).toBe(false);
  });
});
