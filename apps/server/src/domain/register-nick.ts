import { buildReferralReply, NICK_MAX_LENGTH, NICK_MIN_LENGTH, REFERRAL_COMMAND } from "@albion-hub/shared";

/**
 * Slash command `/registrar nick:<nick>` (TASK-035, Q14/Q18/Q31). Funções puras: nome/descrição PT-BR e texto das
 * respostas efêmeras. A regra (validação, pendência única, 409) vive no NickRegistrationService, igual ao painel.
 */
export const REGISTER_COMMAND = {
  name: "registrar",
  description: "Registra ou troca o nick do seu personagem do Albion (vai para aprovação da staff)",
  option: {
    name: "nick",
    description: `Nick exato do personagem: ${NICK_MIN_LENGTH} a ${NICK_MAX_LENGTH} letras ou números`,
    minLength: NICK_MIN_LENGTH,
    maxLength: NICK_MAX_LENGTH,
  },
} as const;

/** Opção de quem indicou no `/registrar` (TASK-123): opcional no comando, porque o membro aprovado troca de nick por ele; obrigatória no primeiro registro. */
export const REGISTER_REFERRER_OPTION = {
  name: REFERRAL_COMMAND.option.name,
  description: "Quem te indicou (digite @ e escolha). Obrigatória no primeiro registro.",
} as const;

/**
 * Resultado do registro de nick, sem tipos de banco (compartilhado com o painel). As três recusas de indicação
 * (TASK-123) não criam conta, pedido nem indicação.
 */
export type RegisterNickOutcome =
  | { kind: "invalid"; error: string }
  | { kind: "same_nick"; gameNick: string }
  /** Quem precisa de indicação não mandou o indicador (AC#1). */
  | { kind: "referral_required" }
  /** Indicador que não é membro ativo (AC#2). `name` só vem da escolha pelo @. */
  | { kind: "referrer_invalid"; name: string | null }
  | { kind: "referrer_self" }
  | { kind: "requested"; created: boolean; nick: string; gameNick: string | null };

/** Onde a recusa aparece: o comando pede a repetição com a opção; o privado e o painel pedem o campo. */
export type RegisterSurface = "command" | "welcome" | "panel";

/** Frase da falta de indicação, por superfície. Diz o que fazer a seguir (Q18). */
const REFERRAL_REQUIRED_TEXT: Record<RegisterSurface, string> = {
  command: "Falta dizer quem te indicou. Repita o /registrar e escolha quem te indicou na opção indicado_por.",
  welcome: "Falta dizer quem te indicou. Preencha o campo Quem te indicou e envie de novo.",
  panel: "Diga quem te indicou: digite o nick de quem te chamou para a guilda.",
};

/** Texto de qualquer recusa de indicação, para a superfície. Quem é recusado não é cadastrado: a frase diz isso. */
export function referralRefusalText(outcome: RegisterNickOutcome, surface: RegisterSurface): string | null {
  switch (outcome.kind) {
    case "referral_required":
      return `${REFERRAL_REQUIRED_TEXT[surface]} Nada foi registrado.`;
    case "referrer_invalid":
      return `${buildReferralReply({ kind: "referrer_invalid", name: outcome.name })} Nada foi registrado.`;
    case "referrer_self":
      return `${buildReferralReply({ kind: "self" })} Nada foi registrado.`;
    default:
      return null;
  }
}

export const REGISTER_REPLIES = {
  wrongGuild: "Esse comando só funciona no servidor da guilda.",
  failed: "Não consegui registrar seu nick agora. Tente de novo em instantes ou use o painel.",
} as const;

/** Texto da resposta efêmera para cada resultado. */
export function buildRegisterReply(outcome: RegisterNickOutcome, surface: RegisterSurface = "command"): string {
  switch (outcome.kind) {
    case "invalid":
      return `Nick inválido: ${outcome.error} O nick tem de ${NICK_MIN_LENGTH} a ${NICK_MAX_LENGTH} caracteres, só letras e números.`;
    case "same_nick":
      return `**${outcome.gameNick}** já é o seu nick atual. Nada foi enviado.`;
    case "referral_required":
    case "referrer_invalid":
    case "referrer_self":
      return referralRefusalText(outcome, surface) ?? "";
    case "requested": {
      const head = outcome.created
        ? `Pedido do nick **${outcome.nick}** enviado para aprovação da staff.`
        : `Seu pedido pendente foi corrigido para **${outcome.nick}**. A staff vai avaliar o nick novo.`;
      const tail = outcome.gameNick
        ? ` Até a aprovação você continua como **${outcome.gameNick}**, com o mesmo acesso.`
        : " Quando aprovarem, seu apelido no servidor muda e você recebe o cargo Membro.";
      return head + tail;
    }
  }
}

/** Comando só vale na guild configurada (Q4): DM ou outro servidor é recusado antes de tocar o banco. */
export const isConfiguredGuild = (guildId: string | null | undefined, expected: string): boolean => !!guildId && guildId === expected;
