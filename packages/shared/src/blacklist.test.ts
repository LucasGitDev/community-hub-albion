import { describe, expect, it } from "vitest";
import {
  blacklistCreateBodySchema,
  blacklistEditBodySchema,
  blacklistIdentifierInputSchema,
  dedupeBlacklistIdentifiers,
  matchBlacklistEntries,
  normalizeBlacklistActor,
  normalizeBlacklistIdentifier,
  normalizeBlacklistName,
  type BlacklistIdentifierKind,
  type BlacklistMatchCandidate,
} from "./blacklist.js";

const ID = "00000000-0000-0000-0000-000000000001";

function entry(id: string, identifiers: [BlacklistIdentifierKind, string][], active = true): BlacklistMatchCandidate {
  return { id, active, aliases: identifiers.map(([kind, value]) => ({ kind, normalizedValue: normalizeBlacklistIdentifier(kind, value) })) };
}

describe("normalizeBlacklistIdentifier", () => {
  it("nomes: caixa + acento + espaço das pontas", () => {
    expect(normalizeBlacklistIdentifier("game_nick", "  L0rdÇão ")).toBe("l0rdcao");
    expect(normalizeBlacklistIdentifier("common_nick", "JOSÉ")).toBe("jose");
  });
  it("discord_handle: sem @ inicial, minúsculo", () => {
    expect(normalizeBlacklistIdentifier("discord_handle", " @@Fulano.Br ")).toBe("fulano.br");
    expect(normalizeBlacklistIdentifier("discord_handle", "fulano")).toBe("fulano");
  });
  it("ids: só espaço das pontas, sem mexer na caixa", () => {
    expect(normalizeBlacklistIdentifier("discord_id", " 123456789012345678 ")).toBe("123456789012345678");
    expect(normalizeBlacklistIdentifier("player_id", " AbC-xyz ")).toBe("AbC-xyz");
  });
  it("normalizeBlacklistName tira acento combinado (NFD) e não toca no resto", () => {
    expect(normalizeBlacklistName("Ação-Ç")).toBe("acao-c");
    expect(normalizeBlacklistName("ÉLÉ")).toBe("ele");
  });
});

describe("schemas", () => {
  it("identificador: rejeita tipo inválido, vazio e @ sozinho", () => {
    expect(blacklistIdentifierInputSchema.safeParse({ kind: "email", value: "x" }).success).toBe(false);
    expect(blacklistIdentifierInputSchema.safeParse({ kind: "game_nick", value: "   " }).success).toBe(false);
    expect(blacklistIdentifierInputSchema.safeParse({ kind: "discord_handle", value: "@" }).success).toBe(false);
    expect(blacklistIdentifierInputSchema.safeParse({ kind: "game_nick", value: " Nick " }).data).toEqual({ kind: "game_nick", value: "Nick" });
  });
  it("criar: exige nome e ≥1 identificador; texto do mural e nota são opcionais e vazios viram nulo", () => {
    const ok = { displayName: "Golpista", identifiers: [{ kind: "game_nick", value: "X" }] };
    const parsed = blacklistCreateBodySchema.safeParse({ ...ok, publicText: "  ", internalNote: "" });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.publicText).toBeNull();
    expect(parsed.success && parsed.data.internalNote).toBeNull();
    expect(blacklistCreateBodySchema.safeParse({ ...ok, identifiers: [] }).success).toBe(false);
    expect(blacklistCreateBodySchema.safeParse({ ...ok, displayName: " " }).success).toBe(false);
  });
  it("criar: limites de tamanho do nome, do mural e da nota", () => {
    const ok = { displayName: "Golpista", identifiers: [{ kind: "game_nick", value: "X" }] };
    expect(blacklistCreateBodySchema.safeParse({ ...ok, displayName: "a".repeat(101) }).success).toBe(false);
    expect(blacklistCreateBodySchema.safeParse({ ...ok, publicText: "a".repeat(501) }).success).toBe(false);
    expect(blacklistCreateBodySchema.safeParse({ ...ok, internalNote: "a".repeat(2001) }).success).toBe(false);
    expect(blacklistCreateBodySchema.safeParse({ ...ok, identifiers: Array.from({ length: 51 }, (_, i) => ({ kind: "game_nick", value: `n${i}` })) }).success).toBe(false);
  });
  it("editar: precisa de ao menos um campo; tirar é por id de identificador", () => {
    expect(blacklistEditBodySchema.safeParse({}).success).toBe(false);
    expect(blacklistEditBodySchema.safeParse({ internalNote: "nova" }).success).toBe(true);
    expect(blacklistEditBodySchema.safeParse({ removeIdentifierIds: ["não-é-uuid"] }).success).toBe(false);
    expect(blacklistEditBodySchema.safeParse({ removeIdentifierIds: [ID] }).success).toBe(true);
  });
});

describe("dedupeBlacklistIdentifiers", () => {
  it("colapsa repetidos pelo valor normalizado (mesmo kind), mantém o primeiro", () => {
    const out = dedupeBlacklistIdentifiers([
      { kind: "game_nick", value: "Zé" },
      { kind: "game_nick", value: "ze" },
      { kind: "common_nick", value: "ze" },
    ]);
    expect(out).toEqual([
      { kind: "game_nick", value: "Zé", normalizedValue: "ze" },
      { kind: "common_nick", value: "ze", normalizedValue: "ze" },
    ]);
  });
});

describe("normalizeBlacklistActor", () => {
  it("normaliza e descarta vazios e duplicados", () => {
    expect(normalizeBlacklistActor({ playerId: " p1 ", discordId: " ", discordHandle: "@Foo", names: ["Zé", "ze", null, undefined, "", "  "] })).toEqual({
      playerId: "p1",
      discordId: null,
      discordHandle: "foo",
      names: ["ze"],
    });
    expect(normalizeBlacklistActor({})).toEqual({ playerId: null, discordId: null, discordHandle: null, names: [] });
  });
});

describe("matchBlacklistEntries (regra BL4)", () => {
  const vilao = entry("e1", [
    ["game_nick", "Vilão"],
    ["common_nick", "Vil"],
    ["discord_id", "111"],
    ["player_id", "albion-1"],
  ]);
  const soNome = entry("e2", [["game_nick", "Fulano"]]);
  const comHandle = entry("e3", [
    ["discord_handle", "@Malandro"],
    ["discord_id", "333"],
  ]);

  it("casa por player_id mesmo com nick trocado", () => {
    expect(matchBlacklistEntries({ playerId: "albion-1", names: ["NickNovo"] }, [vilao])).toEqual([{ entry: vilao, matchedBy: "player_id" }]);
  });
  it("casa por discord_id", () => {
    expect(matchBlacklistEntries({ discordId: "111" }, [vilao])[0]?.matchedBy).toBe("discord_id");
  });
  it("casa por common_nick e por game_nick, sem caixa e sem acento", () => {
    expect(matchBlacklistEntries({ names: ["VIL"] }, [vilao])[0]?.matchedBy).toBe("name");
    expect(matchBlacklistEntries({ names: ["vilao"] }, [vilao])[0]?.matchedBy).toBe("name");
  });
  it("homônimo com discord_id diferente NÃO casa por nome", () => {
    expect(matchBlacklistEntries({ discordId: "999", names: ["Vilão"] }, [vilao])).toEqual([]);
  });
  it("homônimo com player_id diferente NÃO casa por nome", () => {
    expect(matchBlacklistEntries({ playerId: "albion-2", names: ["Vilão"] }, [vilao])).toEqual([]);
  });
  it("pessoa com id casa por nome quando a entrada não tem id daquele tipo", () => {
    expect(matchBlacklistEntries({ discordId: "999", playerId: "x", names: ["fulano"] }, [soNome])[0]?.matchedBy).toBe("name");
  });
  it("casa pelo @ do Discord quando não há conflito de id; conflito veta o @", () => {
    expect(matchBlacklistEntries({ discordHandle: "malandro" }, [comHandle])[0]?.matchedBy).toBe("discord_handle");
    expect(matchBlacklistEntries({ discordHandle: "malandro", discordId: "444" }, [comHandle])).toEqual([]);
  });
  it("entrada inativa não casa", () => {
    const tirada = entry("e4", [["player_id", "albion-1"]], false);
    expect(matchBlacklistEntries({ playerId: "albion-1" }, [tirada])).toEqual([]);
  });
  it("pessoa sem nada, ou sem coincidência, não casa", () => {
    expect(matchBlacklistEntries({}, [vilao, soNome, comHandle])).toEqual([]);
    expect(matchBlacklistEntries({ names: ["outro"], discordHandle: "outro" }, [vilao, soNome, comHandle])).toEqual([]);
  });
  it("id forte casa antes do nome e a ordem das entradas não muda o resultado", () => {
    const porNome = entry("e5", [["game_nick", "Ladrão"]]);
    const porId = entry("e6", [["player_id", "albion-9"]]);
    const achou = matchBlacklistEntries({ playerId: "albion-9", names: ["Ladrão"] }, [porNome, porId]).map((m) => [m.entry.id, m.matchedBy]);
    expect(achou).toEqual([
      ["e5", "name"],
      ["e6", "player_id"],
    ]);
  });
});
