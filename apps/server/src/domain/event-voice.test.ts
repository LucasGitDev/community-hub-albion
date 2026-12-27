import { describe, expect, it } from "vitest";
import { EVENT_COMMAND_REPLIES, eventVoiceChannelName, membersToMove, resolveEventForCommand, VOICE_CHANNEL_NAME_MAX } from "./event-voice.js";

describe("eventVoiceChannelName", () => {
  it("mantém o nome do evento quando ele já serve", () => {
    expect(eventVoiceChannelName("ZvZ das 21h")).toBe("ZvZ das 21h");
    expect(eventVoiceChannelName("Roads — grupo 2 ⚔️")).toBe("Roads — grupo 2 ⚔️");
  });

  it("normaliza espaço, quebra de linha e caracteres de controle", () => {
    expect(eventVoiceChannelName("  ZvZ \n  das   21h \t")).toBe("ZvZ das 21h");
  });

  it("corta no limite do Discord sem deixar o canal sem nome", () => {
    const long = eventVoiceChannelName("A".repeat(150));
    expect(long).toHaveLength(VOICE_CHANNEL_NAME_MAX);
    expect(long.endsWith("…")).toBe(true);
    expect(eventVoiceChannelName("   ")).toBe("Evento");
    expect(eventVoiceChannelName("\n\t")).toBe("Evento");
  });
});

describe("membersToMove (Q29)", () => {
  const signups = [
    { discordId: "1", status: "confirmed" as const },
    { discordId: "2", status: "confirmed" as const },
    { discordId: "3", status: "waitlist" as const },
  ];

  it("move só confirmado que está no Aguardando Evento", () => {
    expect(membersToMove(signups, ["1", "2"])).toEqual(["1", "2"]);
  });

  it("ignora lista de espera mesmo estando presente", () => {
    expect(membersToMove(signups, ["1", "3"])).toEqual(["1"]);
  });

  it("ignora confirmado ausente: ninguém é puxado de outro canal", () => {
    expect(membersToMove(signups, [])).toEqual([]);
    expect(membersToMove(signups, ["9"])).toEqual([]);
  });

  it("ignora quem está presente sem estar inscrito e não repete ninguém", () => {
    expect(membersToMove(signups, ["1", "1", "99"])).toEqual(["1"]);
  });
});

describe("resolveEventForCommand", () => {
  const a = { id: "11111111-1111-4111-8111-111111111111", code: "A7K2", name: "ZvZ das 21h" };
  const b = { id: "22222222-2222-4222-8222-222222222222", code: "C3D4", name: "ZvZ das 23h" };

  it("sem busca resolve quando há um candidato só", () => {
    expect(resolveEventForCommand([a], undefined)).toEqual({ kind: "found", event: a });
    expect(resolveEventForCommand([], "")).toEqual({ kind: "none" });
    expect(resolveEventForCommand([a, b], null)).toEqual({ kind: "ambiguous", candidates: [a, b] });
  });

  it("id exato ganha de nome e id desconhecido não vira busca por texto", () => {
    expect(resolveEventForCommand([a, b], b.id.toUpperCase())).toEqual({ kind: "found", event: b });
    expect(resolveEventForCommand([a, b], "33333333-3333-4333-8333-333333333333")).toEqual({ kind: "none" });
  });

  it("nome exato ganha do parcial; parcial ambíguo lista os candidatos", () => {
    expect(resolveEventForCommand([a, b], "zvz das 21h")).toEqual({ kind: "found", event: a });
    expect(resolveEventForCommand([a, b], "ZvZ")).toEqual({ kind: "ambiguous", candidates: [a, b] });
    expect(resolveEventForCommand([a, b], "roads")).toEqual({ kind: "none" });
  });

  it("código com ou sem #, em qualquer caixa (TASK-061, AC#5)", () => {
    for (const query of ["C3D4", "#C3D4", "c3d4", " #c3D4 "]) expect(resolveEventForCommand([a, b], query)).toEqual({ kind: "found", event: b });
  });

  it("código ganha do nome, e um nome com cara de código continua achável", () => {
    const named = { id: "33333333-3333-4333-8333-333333333333", code: "D5E6", name: "A7K2" };
    expect(resolveEventForCommand([named, a], "a7k2")).toEqual({ kind: "found", event: a });
    expect(resolveEventForCommand([named, b], "a7k2")).toEqual({ kind: "found", event: named });
  });

  it("código desconhecido é recusado citando o código, mesmo sem candidato nenhum (AC#6)", () => {
    expect(resolveEventForCommand([a, b], "#e7f8")).toEqual({ kind: "unknown_code", code: "E7F8" });
    expect(resolveEventForCommand([], "E7F8")).toEqual({ kind: "unknown_code", code: "E7F8" });
    expect(EVENT_COMMAND_REPLIES.unknownCode("E7F8", "iniciar")).toBe(
      "Não achei nenhum evento com o código #E7F8 que você possa iniciar agora. Confira o código no embed.",
    );
  });

  it("a resposta de ambiguidade mostra o código para desempatar, não o UUID", () => {
    const message = EVENT_COMMAND_REPLIES.ambiguous([a, b]);
    expect(message).toContain("`#A7K2`");
    expect(message).not.toContain(a.id);
    expect(message).toContain(b.name);
  });
});
