import { describe, expect, it } from "vitest";
import { GATEWAY_GUILD_MEMBERS_FLAG, GATEWAY_GUILD_MEMBERS_LIMITED_FLAG, serverMembersIntentEnabled, welcomeOffWarning } from "./bot-intents.js";

describe("Server Members Intent pelas flags da aplicação (TASK-120, NJ5)", () => {
  it("usa os bits que o Discord documenta: 1<<14 e 1<<15", () => {
    expect(GATEWAY_GUILD_MEMBERS_FLAG).toBe(1 << 14);
    expect(GATEWAY_GUILD_MEMBERS_LIMITED_FLAG).toBe(1 << 15);
  });

  it("sem nenhuma das duas flags, o intent fica desligado", () => {
    expect(serverMembersIntentEnabled(0)).toBe(false);
    expect(serverMembersIntentEnabled(1 << 12)).toBe(false);
  });

  it("com GatewayGuildMembers ou GatewayGuildMembersLimited, o intent fica ligado", () => {
    expect(serverMembersIntentEnabled(1 << 14)).toBe(true);
    expect(serverMembersIntentEnabled(1 << 15)).toBe(true);
    expect(serverMembersIntentEnabled((1 << 14) | (1 << 12))).toBe(true);
  });

  it("o aviso diz o que ligar e que é preciso reiniciar, nos dois casos", () => {
    for (const reason of ["intent_off", "read_failed"] as const) {
      const text = welcomeOffWarning(reason);
      expect(text).toContain("Boas-vindas no privado desligadas");
      expect(text).toContain("Server Members Intent");
      expect(text).toContain("Developer Portal");
      expect(text).toContain("reinicie");
    }
  });
});
