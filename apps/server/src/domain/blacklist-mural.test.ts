import { describe, expect, it } from "vitest";
import {
  MURAL_LIMITS,
  buildMuralContent,
  entryIdToToken,
  escapeMural,
  fitMural,
  muralContentHash,
  muralMark,
  readMuralMark,
  tokenToEntryId,
  type MuralEntryInput,
} from "./blacklist-mural.js";

const ID = "3f6c1a2e-9b7d-4c8e-a1f0-5d2b7e9c0a13";
const CRIADA = new Date("2026-12-28T12:00:00.000Z");

const entrada = (over: Partial<MuralEntryInput> = {}): MuralEntryInput => ({
  id: ID,
  displayName: "Golpista Teste",
  publicText: "Roubou o split de 12/09",
  identifiers: [
    { kind: "game_nick", value: "NickDoJogo" },
    { kind: "common_nick", value: "Apelidinho" },
    { kind: "player_id", value: "PLAYER-ABC" },
    { kind: "discord_id", value: "912345678901234567" },
    { kind: "discord_handle", value: "handle_secreto" },
  ],
  createdAt: CRIADA,
  ...over,
});

/** Texto como a pessoa lê: tira a barra de escape e o zero-width. Usado para provar que nada se perdeu no corte. */
const leitura = (escaped: string) => escaped.replace(/\u200B/g, "").replace(/\\(.)/g, "$1");

describe("conteúdo do mural (TASK-114.03, AC 1)", () => {
  it("mostra nome, texto, identificadores do jogo e a data de entrada, sem nota interna nem dado do Discord", () => {
    const content = buildMuralContent(entrada());
    expect(content.title).toBe("Golpista Teste");
    expect(content.description).toBe("Roubou o split de 12/09");
    const campos = Object.fromEntries(content.fields.map((f) => [f.name, f.value]));
    expect(campos["Identificadores do jogo"]).toBe("Nick do jogo: NickDoJogo\nApelido: Apelidinho\nID no Albion: PLAYER\\-ABC");
    expect(campos["Na blacklist desde"]).toBe("28/12/2026");

    const tudo = JSON.stringify(content);
    expect(tudo).not.toContain("912345678901234567");
    expect(tudo).not.toContain("handle_secreto");
    expect(tudo).not.toContain("ID do Discord");
    expect(tudo).not.toContain("@ do Discord");
  });

  it("entrada sem texto do mural continua no conteúdo, só sem descrição", () => {
    const content = buildMuralContent(entrada({ publicText: null }));
    expect(content.description).toBeUndefined();
    expect(content.title).toBe("Golpista Teste");
    expect(content.fields.map((f) => f.name)).toEqual(["Identificadores do jogo", "Na blacklist desde"]);
  });

  it("banido sem nick do jogo: o @ ou o id do Discord usado como nome nunca vai para o mural", () => {
    const discord = [
      { kind: "discord_id" as const, value: "912345678901234567" },
      { kind: "discord_handle" as const, value: "handle_secreto" },
    ];
    for (const displayName of ["@handle_secreto", "Handle_Secreto", "912345678901234567"]) {
      const content = buildMuralContent(entrada({ displayName, identifiers: discord }));
      expect(content.title).toBe("Pessoa sem nick do jogo");
      expect(JSON.stringify(content).toLowerCase()).not.toMatch(/handle|912345678901234567/);
    }
    // O identificador pode ter ficado de fora da entrada (já estava em outra): o @ no nome basta para esconder.
    expect(buildMuralContent(entrada({ displayName: "@outro_handle", identifiers: [] })).title).toBe("Pessoa sem nick do jogo");
  });

  it("nome que é o @ do Discord dá lugar ao primeiro identificador do jogo", () => {
    expect(buildMuralContent(entrada({ displayName: "@handle_secreto" })).title).toBe("NickDoJogo");
  });

  it("texto só com espaço conta como sem texto", () => {
    expect(buildMuralContent(entrada({ publicText: "   \n  " })).description).toBeUndefined();
  });

  it("entrada só com identificadores do Discord não ganha o campo do jogo, mas segue com nome e data", () => {
    const content = buildMuralContent(entrada({ identifiers: [{ kind: "discord_id", value: "912345678901234567" }] }));
    expect(content.fields.map((f) => f.name)).toEqual(["Na blacklist desde"]);
  });

  it("data em São Paulo: 02h30 UTC do dia 28 ainda é dia 27", () => {
    const content = buildMuralContent(entrada({ createdAt: new Date("2026-12-28T02:30:00.000Z") }));
    expect(content.fields.find((f) => f.name === "Na blacklist desde")?.value).toBe("27/12/2026");
  });

  it("o hash é estável para o mesmo conteúdo e muda quando o que aparece muda", () => {
    const a = muralContentHash(buildMuralContent(entrada()));
    expect(muralContentHash(buildMuralContent(entrada()))).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(muralContentHash(buildMuralContent(entrada({ publicText: "outro texto" })))).not.toBe(a);
    expect(muralContentHash(buildMuralContent(entrada({ displayName: "Outro nome" })))).not.toBe(a);
  });
});

describe("escape de markdown, menção e link (TASK-114.03, AC 5)", () => {
  it("escapa markdown, link mascarado, menção e link automático", () => {
    const out = escapeMural("*negrito* [site](https://x.com) @everyone <@123456789012345678> https://y.com");
    expect(out).toContain("\\*negrito\\*");
    expect(out).toContain("\\[site\\]\\(https");
    expect(out).not.toContain("@everyone");
    expect(out).toContain("\\<@\u200B123456789012345678\\>");
    expect(out).not.toContain("https://");
    expect(leitura(out)).toBe("*negrito* [site](https://x.com) @everyone <@123456789012345678> https://y.com");
  });

  it("aplica o escape a todo texto digitado: nome, texto e identificadores", () => {
    const content = buildMuralContent(entrada({ displayName: "@everyone", publicText: "**forte**", identifiers: [{ kind: "game_nick", value: "[x](y)" }] }));
    expect(content.title).not.toContain("@everyone");
    expect(content.description).toBe("\\*\\*forte\\*\\*");
    expect(content.fields[0]!.value).toContain("\\[x\\]\\(y\\)");
  });
});

describe("cortes nos limites do Discord (TASK-114.03)", () => {
  it("nome corta em 256 pontos de código com reticências e sem partir escape", () => {
    const out = fitMural("*".repeat(400), MURAL_LIMITS.title);
    expect(Array.from(out).length).toBeLessThanOrEqual(MURAL_LIMITS.title);
    expect(out.endsWith("…")).toBe(true);
    expect(leitura(out)).toBe("*".repeat(leitura(out).length - 1) + "…");
  });

  it("texto do mural corta em 4096 e a leitura continua sendo um prefixo do original", () => {
    const original = "*".repeat(5000);
    const content = buildMuralContent(entrada({ publicText: original }));
    expect(Array.from(content.description!).length).toBeLessThanOrEqual(MURAL_LIMITS.description);
    const lido = leitura(content.description!);
    expect(lido.endsWith("…")).toBe(true);
    expect(original.startsWith(lido.slice(0, -1))).toBe(true);
  });

  it("valor de campo corta em 1024 mesmo com muitos identificadores", () => {
    const muitos = Array.from({ length: 80 }, (_, i) => ({ kind: "game_nick" as const, value: `Nick${i}`.padEnd(40, "x") }));
    const campo = buildMuralContent(entrada({ identifiers: muitos })).fields[0]!;
    expect(Array.from(campo.value).length).toBeLessThanOrEqual(MURAL_LIMITS.fieldValue);
    expect(campo.value.endsWith("…")).toBe(true);
  });

  it("texto que cabe passa sem reticências", () => {
    expect(fitMural("curto", 10)).toBe("curto");
  });

  it("nunca corta no meio de um par de pontos de código (emoji)", () => {
    const out = fitMural("😀".repeat(300), 100);
    expect(Array.from(out).length).toBeLessThanOrEqual(100);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("marca do rodapé: ida e volta (TASK-114.03, AC 3)", () => {
  it("o id da entrada vai e volta pelo token curto em base64url", () => {
    const token = entryIdToToken(ID);
    expect(token).toHaveLength(22);
    expect(tokenToEntryId(token)).toBe(ID);
  });

  it("a marca lida devolve o id e o hash gravados", () => {
    const hash = muralContentHash(buildMuralContent(entrada()));
    const marca = muralMark(ID, hash);
    expect(readMuralMark(marca)).toEqual({ entryId: ID, hash });
  });

  it("rodapé que não é marca do mural volta null: texto de outro, hash errado, token que não é de UUID", () => {
    expect(readMuralMark(null)).toBeNull();
    expect(readMuralMark(undefined)).toBeNull();
    expect(readMuralMark("")).toBeNull();
    expect(readMuralMark("Feito pelo bot de eventos")).toBeNull();
    expect(readMuralMark(`Mural da blacklist · ${entryIdToToken(ID)}:1234`)).toBeNull();
    expect(readMuralMark(`Mural da blacklist · ${"A".repeat(21)}:12345678`)).toBeNull();
    expect(readMuralMark(`Mural da blacklist · ${entryIdToToken(ID)}:12345678 extra`)).toBeNull();
  });

  it("token de 22 caracteres que decodifica para um UUID válido é marca bem formada (o serviço a trata como órfã)", () => {
    expect(readMuralMark(`Mural da blacklist · ${"A".repeat(22)}:12345678`)).toEqual({ entryId: "00000000-0000-0000-0000-000000000000", hash: "12345678" });
  });

  it("id que não é UUID não vira marca", () => {
    expect(() => entryIdToToken("não-é-uuid")).toThrow();
  });
});
