import { describe, expect, it } from "vitest";
import { formatDateTime } from "@/lib/format";
import {
  banBlacklistCopy,
  muralLine,
  muralRemoveHint,
  muralTextHint,
  withPendingIdentifier,
  counterState,
  draftFromEntry,
  identifierError,
  identifierLabel,
  listKey,
  prefillFromMember,
  publicTextChange,
  summarizeEdit,
  conflictMessage,
  type BlacklistDraft,
} from "./blacklist";

describe("identifierLabel", () => {
  it("nomeia cada tipo do jeito que a staff fala", () => {
    expect(identifierLabel("game_nick")).toBe("Nick do jogo");
    expect(identifierLabel("common_nick")).toBe("Outro apelido");
    expect(identifierLabel("discord_id")).toBe("ID do Discord");
    expect(identifierLabel("discord_handle")).toBe("@ do Discord");
    expect(identifierLabel("player_id")).toBe("ID no Albion");
  });
});

describe("identifierError", () => {
  it("recusa valor vazio ou que vira vazio depois de normalizar", () => {
    expect(identifierError("game_nick", "   ")).toBe("Informe o valor do identificador.");
    expect(identifierError("discord_handle", "@@  ")).toBe("Informe o valor do identificador.");
  });

  it("recusa valor longo demais e aceita o normal", () => {
    expect(identifierError("common_nick", "a".repeat(201))).toMatch(/muito longo/);
    expect(identifierError("discord_id", "123456789012345678")).toBeNull();
  });
});

describe("publicTextChange", () => {
  it("diz o que aconteceu com o texto do mural, com antes e depois", () => {
    expect(publicTextChange(null, null)).toEqual({ kind: "unchanged", before: null, after: null });
    expect(publicTextChange("", null)).toEqual({ kind: "unchanged", before: null, after: null });
    expect(publicTextChange(null, "roubou o split")).toEqual({ kind: "set", before: null, after: "roubou o split" });
    expect(publicTextChange("antigo", "novo")).toEqual({ kind: "changed", before: "antigo", after: "novo" });
    expect(publicTextChange("antigo", "  ")).toEqual({ kind: "cleared", before: "antigo", after: null });
  });
});

describe("summarizeEdit", () => {
  const base: BlacklistDraft = { displayName: "Fulano", publicText: "texto", internalNote: "nota", identifiers: [] };

  it("sem mudança real não gera linha nenhuma", () => {
    expect(summarizeEdit(base, base, [])).toEqual([]);
  });

  it("mostra mural de antes e depois, e a nota só como 'alterada', nunca o valor", () => {
    const lines = summarizeEdit(base, { ...base, publicText: "novo", internalNote: "outra nota" }, []);
    expect(lines).toContain('Mural: de "texto" para "novo"');
    expect(lines).toContain("Nota interna: alterada");
    expect(lines.join(" ")).not.toContain("outra nota");
  });

  it("lista identificadores incluídos e tirados", () => {
    const lines = summarizeEdit(base, { ...base, identifiers: [{ kind: "player_id", value: "abc" }] }, ["Nick do jogo: Velho"]);
    expect(lines).toContain("Identificadores incluídos: ID no Albion: abc");
    expect(lines).toContain("Identificadores tirados: Nick do jogo: Velho");
  });
});

describe("prefillFromMember", () => {
  it("preenche só o que o painel conhece, sem duplicar nem deixar vazio", () => {
    const pre = prefillFromMember({ id: "u1", discordId: "1234567890", discordUsername: "fulano_d", displayName: "Fulano", gameNick: "FulanoGame", albion: { playerId: "pid-9" } });
    expect(pre.displayName).toBe("FulanoGame");
    expect(pre.identifiers).toEqual([
      { kind: "game_nick", value: "FulanoGame" },
      { kind: "common_nick", value: "Fulano" },
      { kind: "discord_id", value: "1234567890" },
      { kind: "discord_handle", value: "fulano_d" },
      { kind: "player_id", value: "pid-9" },
    ]);
  });

  it("sem nick do jogo, o nome do painel vira o nome da entrada e não repete como apelido", () => {
    const pre = prefillFromMember({ id: "u2", discordId: "99", discordUsername: "x", displayName: "Só Nome", gameNick: null, albion: { playerId: null } });
    expect(pre.displayName).toBe("Só Nome");
    expect(pre.identifiers.map((i) => i.kind)).toEqual(["discord_id", "discord_handle"]);
  });
});

describe("draftFromEntry", () => {
  it("copia nome, textos e não traz identificadores já existentes (a edição os lista à parte)", () => {
    const draft = draftFromEntry({ displayName: "A", publicText: null, internalNote: "n" });
    expect(draft).toEqual({ displayName: "A", publicText: "", internalNote: "n", identifiers: [] });
  });
});

describe("counterState", () => {
  it("normal, perto do limite e estourado", () => {
    expect(counterState(10, 500)).toEqual({ text: "10 de 500", state: "normal" });
    expect(counterState(460, 500)).toEqual({ text: "460 de 500", state: "near" });
    expect(counterState(501, 500)).toEqual({ text: "501 de 500", state: "over" });
  });
});

describe("listKey", () => {
  it("monta a chave da lista pela busca e pelo filtro, sem parâmetro vazio", () => {
    expect(listKey({ q: "", status: "active" })).toBe("status=active");
    expect(listKey({ q: "  fulano ", status: "all" })).toBe("q=fulano&status=all");
  });
});

describe("conflictMessage", () => {
  it("diz em qual entrada o identificador já está", () => {
    expect(conflictMessage([{ kind: "player_id", value: "abc", entry: { id: "e1", displayName: "Velho Conhecido" } }])).toBe(
      'ID no Albion abc já está na blacklist, na entrada "Velho Conhecido".',
    );
  });
});

describe("banBlacklistCopy", () => {
  it("criou, completou e não fez nada, cada um com o que a staff precisa ler", () => {
    expect(banBlacklistCopy({ action: "created", entryId: "e", displayName: "Fulano", leftOut: [] }).title).toBe("Fulano entrou na blacklist.");
    expect(banBlacklistCopy({ action: "completed", entryId: "e", displayName: "Fulano", leftOut: ["x"] }).title).toBe("A entrada de Fulano foi completada.");
    const none = banBlacklistCopy({ action: "none", entryId: null, displayName: null, leftOut: [] });
    expect(none.tone).toBe("warning");
    expect(none.body).toMatch(/nenhum identificador livre/);
  });
});

describe("withPendingIdentifier", () => {
  const draft: BlacklistDraft = { displayName: "A", publicText: "", internalNote: "", identifiers: [{ kind: "common_nick", value: "Outro" }] };

  it("sem valor digitado devolve o próprio rascunho", () => {
    expect(withPendingIdentifier(draft, "game_nick", "   ")).toEqual({ ok: true, draft });
  });

  it("valor válido entra no próximo rascunho e o atual não muda", () => {
    const res = withPendingIdentifier(draft, "discord_id", " 123456789012345678 ");
    expect(res).toEqual({ ok: true, draft: { ...draft, identifiers: [...draft.identifiers, { kind: "discord_id", value: "123456789012345678" }] } });
    expect(draft.identifiers).toHaveLength(1);
  });

  it("inválido ou repetido devolve erro e não inclui nada", () => {
    expect(withPendingIdentifier(draft, "discord_id", "a".repeat(201))).toEqual({ ok: false, error: expect.stringMatching(/muito longo/) });
    expect(withPendingIdentifier(draft, "common_nick", "outro")).toEqual({ ok: false, error: "Esse identificador já está na lista deste formulário." });
  });
});

describe("frases que dependem da situação do mural (TASK-114.03)", () => {
  const iso = "2026-12-28T12:00:00.000Z";
  const hora = formatDateTime(iso);

  it("sem situação carregada, nenhuma frase afirma ligado nem desligado", () => {
    for (const text of [muralLine(null).text, muralTextHint(null), muralRemoveHint(null)]) {
      expect(text).not.toContain("não está ligado");
      expect(text).not.toContain("desligado");
    }
    expect(muralTextHint(null)).toContain("quando ele estiver ligado");
  });

  it("desligado: diz o motivo e que nada é publicado", () => {
    const status = { state: "off" as const, reason: "Falta configurar o canal do mural na configuração do servidor." };
    expect(muralLine(status)).toEqual({ tone: "neutral", text: `Mural desligado. ${status.reason}` });
    expect(muralTextHint(status)).toContain("desligado");
    expect(muralRemoveHint(status)).toContain("nada foi publicado");
  });

  it("ligado: nome, nicks do jogo e texto aparecem mesmo sem texto escrito", () => {
    const status = { state: "ok" as const, syncedAt: iso, count: 3 };
    expect(muralLine(status)).toEqual({ tone: "success", text: `Mural ligado: 3 pessoas no canal, sincronizado às ${hora}.` });
    expect(muralTextHint(status)).toContain("o nome e os nicks do jogo, mesmo sem texto");
  });

  it("erro: mostra o motivo, a última tentativa e a última vez que deu certo", () => {
    const line = muralLine({ state: "error", reason: "O bot não tem permissão no canal do mural.", lastAttemptAt: iso, lastOkAt: iso });
    expect(line.tone).toBe("danger");
    expect(line.text).toContain("O bot não tem permissão no canal do mural.");
    expect(line.text).toContain(`Última tentativa às ${hora}`);
    expect(line.text).toContain(`última sincronização que deu certo às ${hora}`);
    expect(muralLine({ state: "error", reason: "x", lastAttemptAt: iso, lastOkAt: null }).text).toContain("nenhuma sincronização deu certo ainda");
  });

  it("pendente: não afirma ligado", () => {
    expect(muralLine({ state: "pending" }).text).toContain("primeira sincronização ainda não terminou");
  });
});
