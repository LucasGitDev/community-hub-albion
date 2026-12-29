import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";
import { buildMuralContent, muralContentHash, muralMark, type MuralEntryInput } from "../domain/blacklist-mural.js";
import { DiscordJsBlacklistMuralGateway } from "./blacklist-mural.gateway.js";
import { reconcileMural, type MuralDesired } from "./blacklist-mural.reconcile.js";

/**
 * Troca do canal do mural em Configurações (TASK-122, item 4). Gateway discord.js real, cliente falso com dois canais.
 * A mensagem do canal antigo não existe no novo: a passada seguinte publica no novo e nunca tenta editar o id antigo.
 */

const GUILD = "123456789012345678";
const CANAL_A = "834567890123456789";
const CANAL_B = "834567890123456790";
const BOT = "900000000000000001";
const ENTRY_A = "11111111-1111-4111-8111-111111111111";
const ENTRY_B = "22222222-2222-4222-8222-222222222222";
const CRIADA = new Date("2026-12-28T12:00:00.000Z");

function want(entryId: string, displayName: string): MuralDesired {
  const input: MuralEntryInput = { id: entryId, displayName, publicText: null, identifiers: [{ kind: "game_nick", value: `Nick${displayName}` }], createdAt: CRIADA };
  const content = buildMuralContent(input);
  const hash = muralContentHash(content);
  return { entryId, hash, post: { content, footer: muralMark(entryId, hash) } };
}

type Stored = { id: string; authorId: string; footer: string | null };

/** Dois canais com mensagens próprias; edit/delete só acham o que está no canal onde foram chamados. */
function fakeClient() {
  const store = new Map<string, Stored[]>([
    [CANAL_A, []],
    [CANAL_B, []],
  ]);
  const edits: { channel: string; id: string }[] = [];
  let seq = 1000;
  const channelOf = (id: string) => {
    const messages = store.get(id);
    if (!messages) return null;
    return {
      type: ChannelType.GuildText,
      guildId: GUILD,
      send: async (payload: { embeds: { footer: { text: string } }[] }) => {
        const message = { id: String(++seq), authorId: BOT, footer: payload.embeds[0]!.footer.text };
        messages.push(message);
        return { id: message.id };
      },
      messages: {
        fetch: async () => new Map(messages.map((m) => [m.id, { id: m.id, author: { id: m.authorId }, embeds: [{ footer: { text: m.footer } }] }])),
        edit: async (messageId: string) => {
          edits.push({ channel: id, id: messageId });
          if (!messages.some((m) => m.id === messageId)) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
        },
        delete: async (messageId: string) => {
          const index = messages.findIndex((m) => m.id === messageId);
          if (index < 0) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
          messages.splice(index, 1);
        },
      },
    };
  };
  const client = {
    user: { id: BOT },
    channels: { fetch: async (id: string) => channelOf(id) },
  };
  return { client, store, edits };
}

describe("mural depois de trocar o canal (TASK-122, item 4)", () => {
  it("a passada seguinte publica tudo no canal novo, sem editar id do canal antigo", async () => {
    const { client, store, edits } = fakeClient();
    let port = CANAL_A;
    const gateway = new DiscordJsBlacklistMuralGateway(client as never, () => port, GUILD);
    const desired = [want(ENTRY_A, "Alfa"), want(ENTRY_B, "Beta")];

    // Canal antigo: o mural fica publicado lá.
    expect((await reconcileMural(gateway, desired)).writes).toBe(2);
    expect(store.get(CANAL_A)).toHaveLength(2);

    // Admin troca o canal. O canal novo está vazio.
    port = CANAL_B;
    const outcome = await reconcileMural(gateway, desired);
    expect(outcome.failed).toBe(0);
    expect(outcome.writes).toBe(2);
    expect(store.get(CANAL_B)).toHaveLength(2);
    // Nenhuma edição de id do canal antigo no canal novo: o mural lê o canal e posta o que falta.
    expect(edits.filter((e) => e.channel === CANAL_B)).toEqual([]);
    // O canal antigo fica como estava: a limpeza dele é à mão, como o aviso da tela diz.
    expect(store.get(CANAL_A)).toHaveLength(2);

    // Próxima passada: canal novo já está certo, nada a escrever.
    expect((await reconcileMural(gateway, desired)).writes).toBe(0);
  });
});
