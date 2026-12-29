import { describe, expect, it } from "vitest";
import { buildStaleWithdrawalView, describeAge, STALE_WITHDRAWAL_MAX_LINES } from "./stale-withdrawal.js";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

describe("texto do saque parado (TASK-109, decisão 6)", () => {
  it("idade em horas até 47 h e em dias a partir de 48 h", () => {
    expect(describeAge(26 * 3_600_000)).toBe("há 26 h");
    expect(describeAge(47 * 3_600_000 + 59 * 60_000)).toBe("há 47 h");
    expect(describeAge(48 * 3_600_000)).toBe("há 2 dias");
    expect(describeAge(0)).toBe("há 0 h");
  });

  it("um saque: título no singular, nick, valor com moeda, idade e link da fila", () => {
    const view = buildStaleWithdrawalView([{ nick: "Erijj", amount: 400_000n, createdAt: ago(30) }], NOW, "https://painel.exemplo/");
    expect(view.title).toBe("Saque parado há mais de 24 h");
    expect(view.description).toContain("• Erijj · 400.000 prata · há 30 h");
    expect(view.description).toContain("https://painel.exemplo/staff/saques");
    expect(view.buttons).toEqual([]);
  });

  it("vários saques na mesma passada: um embed, o mais antigo primeiro", () => {
    const view = buildStaleWithdrawalView(
      [
        { nick: "Novo", amount: 1n, createdAt: ago(25) },
        { nick: "Antigo", amount: 2n, createdAt: ago(100) },
      ],
      NOW,
      null,
    );
    expect(view.title).toBe("2 saques parados há mais de 24 h");
    const rows = view.description!.split("\n");
    expect(rows[0]).toContain("Antigo");
    expect(rows[1]).toContain("Novo");
  });

  it("mais de 10 saques: 10 linhas e 'e mais N', sem estourar o embed", () => {
    const lines = Array.from({ length: 13 }, (_, i) => ({ nick: `Membro${i}`, amount: 1n, createdAt: ago(30 + i) }));
    const view = buildStaleWithdrawalView(lines, NOW, null);
    expect(view.description!.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(STALE_WITHDRAWAL_MAX_LINES);
    expect(view.description).toContain("… e mais 3");
  });

  it("nick vindo de usuário é escapado: nada vira formatação nem menção", () => {
    const view = buildStaleWithdrawalView([{ nick: "@everyone **x**", amount: 5n, createdAt: ago(30) }], NOW, null);
    expect(view.description).not.toContain("**x**");
    expect(view.description).toContain("\\*\\*x\\*\\*");
  });
});
