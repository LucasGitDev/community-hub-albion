import { describe, expect, it } from "vitest";
import { NOVIDADES_KEY, formatDateExtenso, hasNewerVersion, latestVersion, MANAGEMENT_GROUP, markNovidadesSeen, readSeenVersion, RELEASED_VERSIONS, seesManagement, versionsFor } from "./novidades";

/** Storage em memória com o mesmo contrato do localStorage para o que o módulo usa. */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  } as Storage;
}

/** localStorage que lança em toda chamada, como no modo privado bloqueado ou com cota cheia. */
const brokenStorage = {
  getItem: () => {
    throw new Error("bloqueado");
  },
  setItem: () => {
    throw new Error("cheio");
  },
} as unknown as Storage;

describe("versões lançadas", () => {
  it("vêm da mais nova para a mais antiga e nunca incluem Unreleased", () => {
    expect(RELEASED_VERSIONS.map((v) => v.version)).not.toContain("Unreleased");
    expect(latestVersion()).toBe(RELEASED_VERSIONS[0].version);
    expect(latestVersion([])).toBeNull();
  });
});

describe("hasNewerVersion (ponto de novidade)", () => {
  it("primeira visita de todas (sem registro) conta como versão nova", () => {
    expect(hasNewerVersion(null, "1.0.0")).toBe(true);
  });

  it("já abriu a versão atual: sem ponto", () => {
    expect(hasNewerVersion("1.0.0", "1.0.0")).toBe(false);
  });

  it("saiu versão mais nova que a última aberta: com ponto", () => {
    expect(hasNewerVersion("1.0.0", "1.1.0")).toBe(true);
  });

  it("sem nenhuma versão lançada: sem ponto", () => {
    expect(hasNewerVersion(null, null)).toBe(false);
  });
});

describe("readSeenVersion e markNovidadesSeen", () => {
  it("marca a versão e lê de volta na mesma chave", () => {
    const storage = memoryStorage();
    markNovidadesSeen("1.0.0", storage);
    expect(storage.getItem(NOVIDADES_KEY)).toBe("1.0.0");
    expect(readSeenVersion(storage)).toBe("1.0.0");
  });

  it("sem versão lançada não grava nada", () => {
    const storage = memoryStorage();
    markNovidadesSeen(null, storage);
    expect(storage.length).toBe(0);
  });

  it("localStorage indisponível não quebra: lê como nunca visto e não grava", () => {
    expect(readSeenVersion(brokenStorage)).toBeNull();
    expect(() => markNovidadesSeen("1.0.0", brokenStorage)).not.toThrow();
    expect(readSeenVersion(null)).toBeNull();
  });
});

describe("formatDateExtenso", () => {
  it("escreve a data por extenso em português", () => {
    expect(formatDateExtenso("2026-12-29")).toBe("29 de dezembro de 2026");
    expect(formatDateExtenso("2027-01-01")).toBe("1 de janeiro de 2027");
  });

  it("data fora do formato AAAA-MM-DD volta como veio, e ausente vira null", () => {
    expect(formatDateExtenso("ontem")).toBe("ontem");
    expect(formatDateExtenso(undefined)).toBeNull();
  });
});

describe("versionsFor", () => {
  const gestao = { label: MANAGEMENT_GROUP, items: ["x"] };
  const loja = { label: "Loja", items: ["y"] };
  const versions = [
    { version: "1.1.0", groups: [gestao] },
    { version: "1.0.0", groups: [loja, gestao] },
  ];

  it("membro não lê gestão, e versão só de gestão nem conta como nova para ele", () => {
    expect(versionsFor(false, versions)).toEqual([{ version: "1.0.0", groups: [loja] }]);
    expect(latestVersion(versionsFor(false, versions))).toBe("1.0.0");
  });

  it("quem gere lê tudo, e o nome do grupo existe no changelog real", () => {
    expect(versionsFor(true, versions)).toEqual(versions);
    expect(RELEASED_VERSIONS.some((v) => v.groups.some((g) => g.label === MANAGEMENT_GROUP))).toBe(true);
    expect(seesManagement({ roles: ["member"], capabilities: [] })).toBe(false);
    expect(seesManagement({ roles: ["member"], capabilities: ["shop:manage"] })).toBe(true);
    expect(seesManagement({ roles: ["admin"], capabilities: [] })).toBe(true);
  });
});
