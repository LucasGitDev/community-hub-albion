import { describe, expect, it } from "vitest";
import { shortCommit } from "./version.js";

describe("version (TASK-100)", () => {
  it("commit curto tem 7 caracteres, igual à tag sha-xxxxxxx", () => {
    expect(shortCommit("6a7c7d3f0e1b2c3d4e5f60718293a4b5c6d7e8f9")).toBe("6a7c7d3");
  });
});
