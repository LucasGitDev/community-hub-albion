import type { BlacklistIdentifierKind } from "@albion-hub/shared";
import type { EmbedView } from "./embed-view.js";
import { fitMural, MURAL_COLOR } from "./blacklist-mural.js";

/**
 * Aviso à staff quando alguém da blacklist entra, registra nick ou se inscreve (TASK-114.04, BL5). Função PURA:
 * monta a view do embed a partir do que já foi achado. Sem I/O e sem discord.js.
 *
 * O aviso NUNCA mostra a nota interna. A entrada que chega aqui tem só nome, texto do mural e o identificador que
 * coincidiu: a nota não tem campo neste tipo, e o teste do serviço prova que ela não sai.
 */

export type BlacklistAlertTrigger = "join" | "nick" | "signup";

/** Uma coincidência: a entrada, o texto do mural dela (se houver) e o identificador que casou. */
export interface BlacklistAlertHit {
  entryName: string;
  publicText: string | null;
  identifier: { kind: BlacklistIdentifierKind; value: string };
}

const WHAT: Record<BlacklistAlertTrigger, string> = {
  join: "Entrou no servidor",
  nick: "Registrou um nick",
  signup: "Se inscreveu em um evento",
};

/** Rótulos dos identificadores em português, como aparecem no aviso. */
const KIND_LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "nick do jogo",
  common_nick: "apelido",
  discord_id: "id do Discord",
  discord_handle: "@ do Discord",
  player_id: "id no Albion",
};

/** Limites: o aviso cabe no embed e não passa do limite de campos do Discord. Coincidências além disso viram "e mais N". */
const MAX_HITS_SHOWN = 5;
const NAME_LIMIT = 200;
const VALUE_LIMIT = 300;

/** Menção só para snowflake; o que não for número vira texto escapado, para nunca montar menção de algo estranho. */
function mention(discordId: string): string {
  return /^\d+$/.test(discordId) ? `<@${discordId}>` : fitMural(discordId, NAME_LIMIT);
}

export function buildBlacklistAlertView(input: { trigger: BlacklistAlertTrigger; discordId: string; hits: readonly BlacklistAlertHit[]; panelUrl: string | null }): EmbedView {
  const shown = input.hits.slice(0, MAX_HITS_SHOWN);
  const hidden = input.hits.length - shown.length;
  const panel = input.panelUrl ? `Painel: ${input.panelUrl.replace(/\/+$/, "")}/admin/blacklist` : undefined;
  const description = [hidden > 0 ? `E mais ${hidden} coincidência(s) na blacklist.` : null, panel ?? null].filter((line): line is string => line !== null).join("\n");

  return {
    title: "Alguém da blacklist",
    ...(description ? { description } : {}),
    color: MURAL_COLOR,
    fields: [
      { name: "Quem", value: mention(input.discordId), inline: true },
      { name: "O que fez", value: WHAT[input.trigger], inline: true },
      ...shown.map((hit) => ({
        name: `Entrada: ${fitMural(hit.entryName, NAME_LIMIT)}`,
        value: [
          `Coincidiu por ${KIND_LABEL[hit.identifier.kind]}: ${fitMural(hit.identifier.value, VALUE_LIMIT)}`,
          hit.publicText ? `Texto do mural: ${fitMural(hit.publicText, VALUE_LIMIT)}` : null,
        ]
          .filter((line): line is string => line !== null)
          .join("\n"),
      })),
    ],
    buttons: [],
  };
}
