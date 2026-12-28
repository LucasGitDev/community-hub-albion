import { describe, expect, it } from "vitest";
import { buildArgs, buildInfo } from "./build-info.mjs";

describe("buildInfo (TASK-100, build-args da imagem)", () => {
  it("data do build é a do commit em ISO UTC, igual para qualquer arquitetura", () => {
    const info = buildInfo({ sha: "6a7c7d3f", version: "0.1.0", committedAt: "2026-12-28T11:15:01-03:00" });
    expect(info).toEqual({ APP_VERSION: "0.1.0", APP_COMMIT: "6a7c7d3f", APP_BUILT_AT: "2026-12-28T14:15:01.000Z" });
    expect(buildInfo({ sha: "x", version: "0.1.0", committedAt: "2026-12-28T11:15:01-03:00" }).APP_BUILT_AT).toBe(info.APP_BUILT_AT);
  });

  it("data inválida ou ausente vira string vazia (a API expõe null)", () => {
    expect(buildInfo({ sha: "a", version: "0.1.0", committedAt: "" }).APP_BUILT_AT).toBe("");
    expect(buildInfo({ sha: "a", version: "0.1.0" }).APP_BUILT_AT).toBe("");
  });

  it("versão ausente vira vazio", () => {
    expect(buildInfo({ sha: "a", version: undefined, committedAt: "2026-01-01T00:00:00Z" }).APP_VERSION).toBe("");
  });

  it("buildArgs gera um --build-arg por valor", () => {
    expect(buildArgs({ APP_VERSION: "0.1.0", APP_COMMIT: "abc", APP_BUILT_AT: "" })).toBe("--build-arg APP_VERSION=0.1.0 --build-arg APP_COMMIT=abc --build-arg APP_BUILT_AT=");
  });
});
