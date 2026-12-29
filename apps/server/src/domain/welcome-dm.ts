import { NICK_MAX_LENGTH, NICK_MIN_LENGTH } from "@albion-hub/shared";
import type { EmbedView } from "./embed-view.js";

/**
 * Boas-vindas no privado de quem entra no servidor (TASK-120, NJ5/NJ6). Funções puras: montam a view neutra
 * (sem discord.js) e decidem quem recebe. O texto é curto e de tom de guilda, sem emoji de enfeite.
 */

/** customId fixo do botão: sem estado em memória, então funciona depois de reiniciar o bot. */
export const WELCOME_REGISTER_BUTTON = "welcome/register-nick";

export const WELCOME_NICK_MODAL = {
  customId: "welcome/nick-modal",
  title: "Registrar nick do Albion",
  field: {
    customId: "nick",
    label: "Nick do personagem",
    placeholder: "Como aparece no jogo, ex.: Ravenmoor",
    minLength: NICK_MIN_LENGTH,
    maxLength: NICK_MAX_LENGTH,
  },
  /** Quem te indicou (TASK-123): obrigatório para quem ainda não é membro aprovado. Digitado, porque o seletor de membros não enxerga o servidor daqui. */
  referrerField: {
    customId: "indicado_por",
    label: "Quem te indicou",
    placeholder: "Nick no jogo de quem te chamou para a guilda",
    minLength: NICK_MIN_LENGTH,
    maxLength: NICK_MAX_LENGTH,
  },
} as const;

export const WELCOME_REPLIES = {
  notMember: "Você não está no servidor da guilda, então não dá para registrar o nick por aqui. Entre no servidor e tente de novo.",
  memberCheckFailed: "Não consegui confirmar sua entrada no servidor agora. Tente de novo em instantes.",
  modalFailed: "Não consegui abrir o formulário agora. Tente de novo em instantes.",
  retryHint: "Clique em Registrar meu nick para tentar de novo.",
} as const;

/** Nome de servidor do Discord tem no máximo 100 caracteres: o corte só protege o limite de 256 do título depois do escape. */
const GUILD_NAME_MAX = 100;

/** Escapa o markdown e as menções do Discord, para texto vindo de fora (nome do servidor). */
export function escapeDiscordText(text: string): string {
  return text.replace(/[\\*_~`|>[\]()@<]/g, "\\$&");
}

/** `publicUrl` vem de PUBLIC_URL quando a env existe; sem ela o embed só deixa de citar o painel com link. */
export function buildWelcomeEmbed(input: { guildName: string; publicUrl: string | null }): EmbedView {
  const guild = escapeDiscordText(input.guildName.slice(0, GUILD_NAME_MAX));
  const panel = input.publicUrl ? `: ${input.publicUrl}` : ".";
  return {
    title: `Boas-vindas a ${guild}`,
    description: "Antes de tudo, registre o nick do seu personagem do Albion e diga quem te indicou. É com o nick que o painel e os eventos reconhecem você.",
    color: 0x3498db,
    fields: [
      { name: "O que fazer agora", value: "Clique em **Registrar meu nick**, digite o nick do seu personagem e o nick de quem te indicou. Só leva alguns segundos." },
      { name: "Por que pedimos quem te indicou", value: "A staff precisa saber quem trouxe você para a guilda antes de aprovar o nick. Sem isso o registro não é feito." },
      { name: "Depois do registro", value: "A staff aprova o pedido. Seu apelido no servidor vira o nick do jogo, e o cargo Membro libera o acesso." },
      { name: "Próximos passos", value: `Inscreva-se nos eventos pelo canal de eventos no Discord e acompanhe sua prata no painel${panel}` },
      { name: "Pelo servidor", value: "O comando /registrar no servidor faz o mesmo, com quem te indicou na opção indicado_por." },
    ],
    buttons: [{ customId: WELCOME_REGISTER_BUTTON, label: "Registrar meu nick", style: "primary" }],
  };
}

/** Quem não recebe: bot, quem entrou em outro servidor, banido, quem já tem nick aprovado e quem tem pedido pendente. */
export interface WelcomeCandidate {
  isBot: boolean;
  inConfiguredGuild: boolean;
  /** `unregistered`: sem conta ainda (recebe). `ok`: conta sem banimento. `banned`: não recebe. */
  actor: "unregistered" | "ok" | "banned";
  hasApprovedNick: boolean;
  hasPendingRequest: boolean;
}

export function shouldSendWelcome(candidate: WelcomeCandidate): boolean {
  if (candidate.isBot || !candidate.inConfiguredGuild) return false;
  if (candidate.actor === "banned") return false;
  return !candidate.hasApprovedNick && !candidate.hasPendingRequest;
}
