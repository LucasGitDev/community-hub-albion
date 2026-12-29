import { describe, expect, it } from "vitest";
import { ownWithdrawalBlock } from "./withdrawal-own";

/**
 * SS7 (TASK-116): a tela só explica o que a API já recusaria. Quem decide é o servidor; aqui o motivo
 * aparece antes do clique, com a mesma frase que a API devolve.
 */
describe("ownWithdrawalBlock: motivo visível de quem age no próprio saque", () => {
  const me = { id: "u-staff", roles: ["member", "staff"] };
  const admin = { id: "u-admin", roles: ["member", "staff", "admin"] };

  it("staff não admin no próprio saque: aprovar e pagar ficam bloqueados com a frase", () => {
    expect(ownWithdrawalBlock("u-staff", me, "approve")).toBe("Você não pode aprovar o próprio saque. Peça a outra pessoa da staff.");
    expect(ownWithdrawalBlock("u-staff", me, "settle")).toBe("Você não pode marcar como entregue o próprio saque. Peça a outra pessoa da staff.");
  });

  it("saque de outra pessoa não bloqueia", () => {
    expect(ownWithdrawalBlock("u-outro", me, "approve")).toBeNull();
    expect(ownWithdrawalBlock("u-outro", me, "settle")).toBeNull();
  });

  it("admin não é bloqueado nem no próprio saque", () => {
    expect(ownWithdrawalBlock("u-admin", admin, "approve")).toBeNull();
    expect(ownWithdrawalBlock("u-admin", admin, "settle")).toBeNull();
  });
});
