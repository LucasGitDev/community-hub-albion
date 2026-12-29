import { CAPABILITY_SETS } from "./capabilities.js";
import { describe, expect, it } from "vitest";
import { BAN_EFFECTS, BAN_NON_EFFECTS, BAN_REASON_MAX_LENGTH, BAN_REASON_MIN_LENGTH, banRoleRemovalMessage, bannedSignupReply, validateBanReason, type BanRoleRemovalOutcome } from "./ban.js";
import { defineAbilityFor } from "./permissions.js";

/** Capacidades que os conjuntos caller e staff davam antes (TASK-052.02): o teste monta a pessoa com elas. */
const capsOf = (roles: readonly string[]): string[] => roles.flatMap((r) => (r === "caller" || r === "staff" ? [...CAPABILITY_SETS[r]] : []));

describe("motivo do banimento (TASK-050)", () => {
  it("recusa vazio, só espaço, não-string e curto demais", () => {
    for (const value of ["", "   ", null, undefined, 42, {}]) expect(validateBanReason(value).ok).toBe(false);
    expect(validateBanReason("x".repeat(BAN_REASON_MIN_LENGTH - 1)).ok).toBe(false);
  });

  it("aceita a partir do mínimo e até o máximo, aparando as pontas", () => {
    expect(validateBanReason("x".repeat(BAN_REASON_MIN_LENGTH))).toEqual({ ok: true, reason: "x".repeat(BAN_REASON_MIN_LENGTH) });
    expect(validateBanReason("  roubou o loot  ")).toEqual({ ok: true, reason: "roubou o loot" });
    expect(validateBanReason("x".repeat(BAN_REASON_MAX_LENGTH)).ok).toBe(true);
    expect(validateBanReason("x".repeat(BAN_REASON_MAX_LENGTH + 1)).ok).toBe(false);
  });

  it("a resposta do bot diz o motivo e para onde a pessoa deve ir", () => {
    const reply = bannedSignupReply("roubou o loot do split");
    expect(reply).toContain("roubou o loot do split");
    expect(reply).toContain("staff");
  });

  it("as duas listas explicam o banimento sem se contradizer", () => {
    expect(BAN_EFFECTS.length).toBeGreaterThan(0);
    expect(BAN_NON_EFFECTS.some((t) => t.includes("Discord"))).toBe(true);
    expect(BAN_NON_EFFECTS.some((t) => t.includes("saldo"))).toBe(true);
  });
});

describe("remoção de cargos no banimento (TASK-113, BL1)", () => {
  it("cada desfecho tem uma frase própria, em português, que a tela mostra como está", () => {
    const outcomes: BanRoleRemovalOutcome[] = ["completed", "in_progress", "bot_off", "not_in_guild", "discord_unavailable"];
    const messages = outcomes.map(banRoleRemovalMessage);
    expect(new Set(messages).size).toBe(outcomes.length);
    for (const message of messages) expect(message.length).toBeGreaterThan(10);
    expect(banRoleRemovalMessage("bot_off")).toContain("Bot desligado");
    expect(banRoleRemovalMessage("discord_unavailable")).toContain("Discord indisponível");
    expect(banRoleRemovalMessage("not_in_guild")).toContain("Fora do servidor");
  });

  it("o efeito declarado não promete só o cargo Membro", () => {
    expect(BAN_EFFECTS.some((t) => t.includes("Remove o cargo Membro"))).toBe(false);
    expect(BAN_EFFECTS.some((t) => t.includes("todos os cargos"))).toBe(true);
  });
});

describe("permissão de banir (TASK-050, Q13)", () => {
  const can = (roles: string[]) => defineAbilityFor({ id: "u1", roles: roles as never, capabilities: capsOf(roles as never) }).can("ban", "Ban");

  it("staff e admin banem; member e caller não", () => {
    expect(can(["member"])).toBe(false);
    expect(can(["caller"])).toBe(false);
    expect(can(["member", "caller"])).toBe(false);
    expect(can(["staff"])).toBe(true);
    expect(can(["admin"])).toBe(true);
  });
});
