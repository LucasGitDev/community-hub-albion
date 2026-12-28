import { describe, expect, it } from "vitest";
import { buildVersionInfo } from "./version.js";

describe("buildVersionInfo (TASK-100)", () => {
  it("lê APP_VERSION, APP_COMMIT e APP_BUILT_AT do ambiente", () => {
    expect(buildVersionInfo({ APP_VERSION: "0.1.0", APP_COMMIT: "6a7c7d3f0e1b", APP_BUILT_AT: "2026-12-28T13:50:00.000Z" })).toEqual({
      version: "0.1.0",
      commit: "6a7c7d3f0e1b",
      builtAt: "2026-12-28T13:50:00.000Z",
    });
  });

  it("ausente, vazio ou só espaços vira null em cada campo", () => {
    expect(buildVersionInfo({})).toEqual({ version: null, commit: null, builtAt: null });
    expect(buildVersionInfo({ APP_VERSION: "", APP_COMMIT: "   ", APP_BUILT_AT: undefined })).toEqual({ version: null, commit: null, builtAt: null });
  });

  it("remove espaços das bordas", () => {
    expect(buildVersionInfo({ APP_COMMIT: " abc1234 \n" }).commit).toBe("abc1234");
  });
});
