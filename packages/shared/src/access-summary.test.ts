import { describe, expect, it } from "vitest";
import { accessSummary } from "./access-summary.js";
import { CAPABILITY_SETS } from "./capabilities.js";

describe("accessSummary (TASK-052.03, AC9)", () => {
  it("admin tem acesso total, sem contar caixas", () => {
    expect(accessSummary({ roles: ["member", "admin"], capabilities: ["events:run"] })).toMatchObject({ kind: "admin", label: "Acesso total" });
  });

  it("conjunto staff completo com a marca diz Staff", () => {
    expect(accessSummary({ roles: ["member", "staff"], capabilities: [...CAPABILITY_SETS.staff] })).toMatchObject({ kind: "staff", label: "Staff" });
  });

  it("staff com uma capacidade a mais, ou sem uma, diz Staff, ajustado", () => {
    const more = [...CAPABILITY_SETS.staff, "events:run"];
    expect(accessSummary({ roles: ["member", "staff"], capabilities: more })).toMatchObject({ kind: "staff_adjusted", label: "Staff, ajustado" });
    const less = CAPABILITY_SETS.staff.filter((n) => n !== "withdrawals:pay");
    expect(accessSummary({ roles: ["member", "staff"], capabilities: less })).toMatchObject({ kind: "count", label: `${less.length} permissões` });
  });

  it("caller completo diz Caller, e com uma a mais diz Caller, ajustado", () => {
    expect(accessSummary({ roles: ["member", "caller"], capabilities: [...CAPABILITY_SETS.caller] })).toMatchObject({ kind: "caller", label: "Caller" });
    expect(accessSummary({ roles: ["member", "caller"], capabilities: [...CAPABILITY_SETS.caller, "wallets:view"] })).toMatchObject({
      kind: "caller_adjusted",
      label: "Caller, ajustado",
    });
  });

  it("sem capacidade nenhuma é só o básico, e uma capacidade solta conta como permissão no singular", () => {
    expect(accessSummary({ roles: ["member"], capabilities: [] })).toMatchObject({ kind: "basic", label: "Sem permissões extras" });
    expect(accessSummary({ roles: ["member"], capabilities: ["wallets:view"] })).toMatchObject({ kind: "count", label: "1 permissão" });
  });

  it("três permissões soltas sem marca dizem o número", () => {
    expect(accessSummary({ roles: ["member"], capabilities: ["wallets:view", "bans:manage", "members:view"] })).toMatchObject({ label: "3 permissões" });
  });

  it("nome desconhecido não conta e não faz de conta que é conjunto", () => {
    expect(accessSummary({ roles: ["member"], capabilities: ["inventado:x"] })).toMatchObject({ kind: "basic", count: 0 });
  });
});
