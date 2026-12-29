/**
 * Forma neutra de um embed com botões (sem discord.js): os builders puros montam isto e o gateway
 * converte em payload da API. Nasceu com o embed de nick (TASK-015) e virou compartilhado quando o
 * embed de evento (TASK-022) precisou dos mesmos campos com mais estilos de botão.
 */

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export type EmbedButtonStyle = "primary" | "secondary" | "success" | "danger";

/** Botão que dispara uma interação (o bot recebe o clique pelo `customId`). */
export interface EmbedActionButton {
  customId: string;
  label: string;
  style: EmbedButtonStyle;
  /** Botão visível mas sem clique (ex.: inscrição fechada). */
  disabled?: boolean;
  url?: never;
}

/** Botão de link: abre a `url` no navegador e não passa pelo bot (TASK-110, página do evento). */
export interface EmbedLinkButton {
  url: string;
  label: string;
  customId?: never;
  style?: never;
  disabled?: never;
}

export type EmbedButton = EmbedActionButton | EmbedLinkButton;

export interface EmbedView {
  title: string;
  /** Quando existe, o título vira link (o Discord aceita `url` no embed). */
  titleUrl?: string;
  description?: string;
  color: number;
  fields: EmbedField[];
  buttons: EmbedButton[];
}

/** Limites do Discord: 5 botões por linha, 5 linhas por mensagem (25 no total). */
const BUTTONS_PER_ROW = 5;
const MAX_BUTTON_ROWS = 5;
export const MAX_MESSAGE_BUTTONS = BUTTONS_PER_ROW * MAX_BUTTON_ROWS;

/** Quebra os botões em linhas e descarta o que não cabe (o embed continua legível em vez de a mensagem ser recusada). */
export function buttonRows(buttons: readonly EmbedButton[]): EmbedButton[][] {
  const rows: EmbedButton[][] = [];
  for (let i = 0; i < buttons.length && rows.length < MAX_BUTTON_ROWS; i += BUTTONS_PER_ROW) rows.push(buttons.slice(i, i + BUTTONS_PER_ROW));
  return rows;
}
