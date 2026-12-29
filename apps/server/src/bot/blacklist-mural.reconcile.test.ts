import { describe, expect, it } from "vitest";
import { buildMuralContent, muralContentHash, muralMark, type MuralEntryInput } from "../domain/blacklist-mural.js";
import { FAKE_OTHER_AUTHOR_ID, FakeBlacklistMuralGateway, discordError } from "./fake-blacklist-mural.gateway.js";
import {
  MURAL_MAX_MESSAGES,
  MuralPassError,
  REASON_CHANNEL,
  REASON_NO_PERMISSION,
  REASON_NOT_CONNECTED,
  REASON_READ,
  REASON_TOO_MANY,
  reconcileMural,
  type MuralDesired,
} from "./blacklist-mural.reconcile.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const CRIADA = new Date("2026-12-28T12:00:00.000Z");

/** O que deve estar no canal para uma entrada, montado como o serviço monta (mesma função pura). */
function want(entryId: string, displayName: string, publicText: string | null = null): MuralDesired {
  const input: MuralEntryInput = { id: entryId, displayName, publicText, identifiers: [{ kind: "game_nick", value: `Nick${displayName}` }], createdAt: CRIADA };
  const content = buildMuralContent(input);
  const hash = muralContentHash(content);
  return { entryId, hash, post: { content, footer: muralMark(entryId, hash) } };
}

/** Reconcilia e devolve a contagem. O canal é o que o teste montou; o resultado é o que o teste afirma. */
const pass = (gateway: FakeBlacklistMuralGateway, desired: MuralDesired[]) => reconcileMural(gateway, desired);

describe("reconciliação do mural (TASK-114.03, AC 2 e 3): publicar, editar, apagar", () => {
  it("publica a entrada sem mensagem e uma passada repetida não faz nenhuma escrita", async () => {
    const canal = new FakeBlacklistMuralGateway();
    const desejado = [want(A, "Alfa")];
    expect(await pass(canal, desejado)).toEqual({ failed: 0, writes: 1 });
    expect(canal.ownMessages()).toHaveLength(1);

    canal.writes.length = 0;
    expect(await pass(canal, desejado)).toEqual({ failed: 0, writes: 0 });
    expect(canal.writes).toEqual([]);
  });

  it("edita só a mensagem cujo conteúdo mudou", async () => {
    const canal = new FakeBlacklistMuralGateway();
    await pass(canal, [want(A, "Alfa"), want(B, "Beta")]);
    canal.writes.length = 0;

    expect(await pass(canal, [want(A, "Alfa", "texto novo"), want(B, "Beta")])).toEqual({ failed: 0, writes: 1 });
    expect(canal.writes.map((w) => w.op)).toEqual(["edit"]);
    const alfa = canal.ownMessages().find((m) => m.post?.content.title === "Alfa");
    expect(alfa?.post?.content.description).toBe("texto novo");
  });

  it("apaga a mensagem de entrada que não está mais ativa", async () => {
    const canal = new FakeBlacklistMuralGateway();
    await pass(canal, [want(A, "Alfa"), want(B, "Beta")]);
    canal.writes.length = 0;

    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 1 });
    expect(canal.writes.map((w) => w.op)).toEqual(["remove"]);
    expect(canal.ownMessages().map((m) => m.post?.content.title)).toEqual(["Alfa"]);
  });

  it("mensagem apagada à mão volta na passada seguinte", async () => {
    const canal = new FakeBlacklistMuralGateway();
    await pass(canal, [want(A, "Alfa")]);
    canal.deleteByHand(canal.ownMessages()[0]!.id);

    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 1 });
    expect(canal.ownMessages()).toHaveLength(1);
  });

  it("queda entre publicar e terminar: a mensagem chegou mas a resposta se perdeu, e não duplica", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.failOn("post", 1, discordError(500, "resposta perdida"), true);
    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 1, writes: 0 });
    expect(canal.ownMessages()).toHaveLength(1);

    canal.writes.length = 0;
    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 0 });
    expect(canal.writes).toEqual([]);
    expect(canal.ownMessages()).toHaveLength(1);
  });

  it("duplicata some: fica a mais antiga e as outras saem", async () => {
    const canal = new FakeBlacklistMuralGateway();
    const maisAntiga = canal.seedBot(want(A, "Alfa").post, "100");
    canal.seedBot(want(A, "Alfa").post, "200");
    canal.seedBot(want(A, "Alfa").post, "300");

    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 2 });
    expect(canal.ownMessages().map((m) => m.id)).toEqual([maisAntiga]);
  });

  it("entrada que saiu com duplicatas tira todas", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.seedBot(want(A, "Alfa").post, "100");
    canal.seedBot(want(A, "Alfa").post, "200");
    expect(await pass(canal, [])).toEqual({ failed: 0, writes: 2 });
    expect(canal.ownMessages()).toEqual([]);
  });
});

describe("o que o serviço nunca toca (TASK-114.03, AC 5)", () => {
  it("mensagem de outro autor ou sem marca fica intacta, mesmo quando a marca aponta para entrada ativa", async () => {
    const canal = new FakeBlacklistMuralGateway();
    const alienaId = canal.seedForeign(muralMark(A, "12345678"), "150");
    const semMarcaId = canal.seedBotUnmarked("aviso qualquer do bot", "140");
    const rodapeEstranho = canal.seedForeign("rodapé de outro bot", "160");

    await pass(canal, [want(A, "Alfa")]);
    expect(canal.writes.every((w) => w.messageId !== alienaId && w.messageId !== semMarcaId && w.messageId !== rodapeEstranho)).toBe(true);
    expect(canal.messages.map((m) => m.id)).toEqual(expect.arrayContaining([alienaId, semMarcaId, rodapeEstranho]));

    // Com a entrada saindo, a de outro autor com marca de A continua lá: só a do bot sai.
    await pass(canal, []);
    expect(canal.messages.map((m) => m.id)).toEqual(["140", "150", "160"]);
    expect(canal.messages.find((m) => m.id === alienaId)?.authorId).toBe(FAKE_OTHER_AUTHOR_ID);
  });
});

describe("leitura incompleta não escreve nada (TASK-114.03, AC 2 e 3)", () => {
  it("falha na segunda página não publica nem apaga nada", async () => {
    const canal = new FakeBlacklistMuralGateway();
    for (let i = 0; i < 101; i++) canal.seedForeign(null, String(500 + i));
    canal.seedBot(want(B, "Beta").post, "900");
    canal.failOn("readPage", 2, discordError(500));

    await expect(pass(canal, [want(A, "Alfa")])).rejects.toMatchObject({ reason: REASON_READ });
    expect(canal.writes).toEqual([]);
    expect(canal.ownMessages()).toHaveLength(1);
  });

  it("passar de 2000 mensagens para a passada sem publicar", async () => {
    const canal = new FakeBlacklistMuralGateway();
    for (let i = 0; i <= MURAL_MAX_MESSAGES; i++) canal.seedForeign(null, String(1000 + i));

    const erro = await pass(canal, [want(A, "Alfa")]).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(MuralPassError);
    expect((erro as MuralPassError).reason).toBe(REASON_TOO_MANY);
    expect(canal.writes).toEqual([]);
  });

  it("exatamente 2000 mensagens ainda passa", async () => {
    const canal = new FakeBlacklistMuralGateway();
    for (let i = 0; i < MURAL_MAX_MESSAGES; i++) canal.seedForeign(null, String(1000 + i));
    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 1 });
  });
});

describe("erros do Discord: o que para a passada e o que não para (TASK-114.03, AC 6)", () => {
  it("sem permissão na leitura interrompe com a frase, e a próxima passada com permissão se recupera", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.failAlways("readPage", discordError(50013));
    await expect(pass(canal, [want(A, "Alfa")])).rejects.toMatchObject({ reason: REASON_NO_PERMISSION });

    canal.recover();
    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 1 });
  });

  it("canal inexistente (10003) interrompe a passada antes de escrever", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.failAlways("readPage", discordError(10003));
    await expect(pass(canal, [want(A, "Alfa")])).rejects.toMatchObject({ reason: REASON_CHANNEL });
    expect(canal.writes).toEqual([]);
  });

  it("sem permissão para publicar interrompe a passada: nada mais é escrito", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.failAlways("post", discordError(50013));
    await expect(pass(canal, [want(A, "Alfa"), want(B, "Beta")])).rejects.toMatchObject({ reason: REASON_NO_PERMISSION });
    expect(canal.writes).toEqual([]);
  });

  it("falha numa mensagem não impede as outras", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.failOn("post", 1, discordError(500));
    expect(await pass(canal, [want(A, "Alfa"), want(B, "Beta")])).toEqual({ failed: 1, writes: 1 });
    expect(canal.ownMessages().map((m) => m.post?.content.title)).toEqual(["Beta"]);
  });

  it("Unknown Message (10008) ao editar não é erro: a passada seguinte resolve", async () => {
    const canal = new FakeBlacklistMuralGateway();
    await pass(canal, [want(A, "Alfa")]);
    canal.failOn("edit", 1, discordError(10008));
    expect(await pass(canal, [want(A, "Alfa", "novo")])).toEqual({ failed: 0, writes: 0 });
    expect(await pass(canal, [want(A, "Alfa", "novo")])).toEqual({ failed: 0, writes: 1 });
  });

  it("Unknown Message (10008) ao apagar não é erro", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.seedBot(want(A, "Alfa").post, "100");
    canal.seedBot(want(A, "Alfa").post, "200");
    canal.failOn("remove", 1, discordError(10008));
    expect(await pass(canal, [want(A, "Alfa")])).toEqual({ failed: 0, writes: 0 });
  });

  it("bot ainda sem conexão não lê nem escreve", async () => {
    const canal = new FakeBlacklistMuralGateway();
    canal.botId = null;
    await expect(pass(canal, [want(A, "Alfa")])).rejects.toMatchObject({ reason: REASON_NOT_CONNECTED });
    expect(canal.calls.readPage).toBe(0);
  });
});
