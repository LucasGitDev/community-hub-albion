import {
  attendancePrizeNotice,
  entryFeeLabel,
  eventCancelledText,
  eventJoinButtonId,
  eventLeaveButtonId,
  eventStatusLabel,
  formatAmount,
  formatEventCode,
  freeSlots,
  insufficientEntryFeeMessage,
  MAX_EVENT_ROLE_BUTTONS,
  NO_ENTRY_FEE,
  roleButtonLabel,
  type EventStatus,
} from "@albion-hub/shared";
import { MAX_MESSAGE_BUTTONS, type EmbedButton, type EmbedField, type EmbedView } from "./embed-view.js";

/**
 * Embed de inscrição do evento no canal de eventos (TASK-022, Q27). Funções puras: montam dados planos
 * (sem discord.js) que o gateway vira mensagem. Copy PT-BR.
 *
 * O embed é a lista do evento: um botão por role com as vagas livres, quem está confirmado, quem está
 * na espera e um "Sair". Fora de `open` os botões aparecem desabilitados — a lista continua visível
 * (a galera confere onde ficou), mas ninguém entra nem sai (AC#5).
 *
 * Cancelado (TASK-025, AC#4) e arquivado (TASK-044, AC#3) são os estados sem botão nenhum: a mensagem
 * vira um aviso de fim. Deixar botões cinza ali faria a mensagem parecer um evento que ainda vai
 * acontecer; no cancelado as inscrições já caíram todas, e no arquivado nada mais muda.
 */

export const EVENT_EMBED_COLORS: Record<EventStatus, number> = {
  draft: 0x95a5a6,
  open: 0x2ecc71,
  closed: 0xf1c40f,
  running: 0x3498db,
  finished: 0x7f8c8d,
  cancelled: 0xe74c3c,
  archived: 0x34495e,
};

export interface EventEmbedMember {
  discordId: string;
  /** Nick do Albion quando já aprovado; só enfeita a menção. */
  gameNick: string | null;
}

export interface EventEmbedRole {
  slotId: string;
  name: string;
  /** O que se espera de quem pega a role (TASK-039); null quando ninguém escreveu. */
  description: string | null;
  slots: number;
  confirmed: EventEmbedMember[];
  waitlist: EventEmbedMember[];
  /** Prêmio em Buffunfa da role (TASK-090); ausente ou zero = não paga, e não aparece. */
  buffunfaValue?: bigint;
}

export interface EventEmbedInput {
  eventId: string;
  /** Código visual (TASK-061); vai no título em todos os estados. */
  code: string;
  name: string;
  description: string | null;
  templateName: string | null;
  status: EventStatus;
  startsAt: Date | null;
  roles: EventEmbedRole[];
  /** Motivo do cancelamento (TASK-025); só aparece com o evento cancelado. */
  cancelReason?: string | null;
  /**
   * Taxa de entrada em Buffunfa (TASK-058, F6-12). Vai no embed porque é cobrada **no clique**: quem
   * descobre o preço depois de pagar não teve escolha nenhuma. Zero não aparece — evento gratuito é o normal.
   */
  entryFee?: bigint;
  /** Página do evento no painel (TASK-110): título e botão "Abrir no painel" levam para ela. Null = sem link. */
  pageUrl?: string | null;
}

/**
 * Endereço da página do evento (TASK-110). Só com `PUBLIC_URL` em https: link para http, ou sem a
 * variável, não sai na mensagem, e ela continua como era.
 */
export function eventPageUrl(publicUrl: string | null | undefined, eventId: string): string | null {
  if (!publicUrl?.startsWith("https://")) return null;
  const url = `${publicUrl.replace(/\/+$/, "")}/eventos/${eventId}`;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const PAGE_LINK_LABEL = "Abrir no painel";

/**
 * O botão de link vai por último, depois das roles e do "Sair", se ainda couber nos 25 botões do Discord.
 * Se eles já ocupam tudo, o botão não entra: quem ainda tem o título (que leva o link sempre) chega à página do mesmo jeito.
 */
function withPageLink(buttons: EmbedButton[], pageUrl: string | null | undefined): EmbedButton[] {
  if (!pageUrl || buttons.length >= MAX_MESSAGE_BUTTONS) return buttons;
  return [...buttons, { url: pageUrl, label: PAGE_LINK_LABEL }];
}

const when = (date: Date) => `<t:${Math.floor(date.getTime() / 1000)}:f>`;
const member = (m: EventEmbedMember) => (m.gameNick ? `<@${m.discordId}> (${m.gameNick})` : `<@${m.discordId}>`);
/** Campo do Discord aceita 1024 caracteres; corta na linha para não partir uma menção no meio. */
const lines = (values: string[], empty: string) => {
  if (values.length === 0) return empty;
  const kept: string[] = [];
  let size = 0;
  for (const value of values) {
    if (size + value.length + 1 > 1000) {
      kept.push(`… e mais ${values.length - kept.length}`);
      break;
    }
    kept.push(value);
    size += value.length + 1;
  }
  return kept.join("\n");
};

/** Teto de campos do embed no Discord. O guia de roles só entra se ainda couber. */
const MAX_EMBED_FIELDS = 25;
/** A descrição inteira (200) espicharia a mensagem com 6 roles; o guia é chamada, não manual. */
const ROLE_GUIDE_DESCRIPTION_MAX = 120;

const truncate = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** Teto do título de um embed no Discord. */
const EMBED_TITLE_MAX = 256;

/** Nome e código no título, que é o que se lê de relance no canal; se faltar espaço, quem encolhe é o nome. */
function eventTitle({ name, code }: EventEmbedInput): string {
  const suffix = ` · ${formatEventCode(code)}`;
  return `${truncate(name, EMBED_TITLE_MAX - suffix.length)}${suffix}`;
}

/**
 * "O que cada role faz" (TASK-039): um campo só, antes da lista, em vez de uma linha dentro de cada
 * role. Os campos de role são `inline` (três colunas estreitas) e a descrição ali viraria uma parede
 * de texto que empurra o roster pra baixo. Os botões continuam só nome + vagas: o label do Discord
 * tem 80 caracteres e é a contagem que muda a cada clique.
 */
function roleGuideField(input: EventEmbedInput): EmbedField | null {
  const described = input.roles.filter((r) => r.description);
  if (described.length === 0) return null;
  return { name: "O que cada role faz", value: lines(described.map((r) => `**${r.name}** — ${truncate(r.description!, ROLE_GUIDE_DESCRIPTION_MAX)}`), "—") };
}

/** Teto do nome de um campo no Discord. */
const FIELD_NAME_MAX = 256;

/** " · prêmio 40 BUF" quando a role paga; vazio quando não paga. O prêmio nunca é cortado: quem encolhe é o nome. */
const prizeSuffix = (value: bigint | undefined): string => ((value ?? 0n) > 0n ? ` · prêmio ${formatAmount(value!, "buffunfa")}` : "");

/** Quem ficou em cada role e quem está na espera: a lista do evento, sem nenhuma ação. */
function roleFields(input: EventEmbedInput): EmbedField[] {
  const fields: EmbedField[] = input.roles.map((role) => {
    const count = ` (${role.confirmed.length}/${role.slots})`;
    const prize = prizeSuffix(role.buffunfaValue);
    return {
      name: `${truncate(role.name, Math.max(1, FIELD_NAME_MAX - count.length - prize.length))}${count}${prize}`,
      value: lines(role.confirmed.map(member), freeSlots({ slots: role.slots, confirmed: role.confirmed.length }) > 0 ? "Vaga livre" : "—"),
      inline: true,
    };
  });
  const waiting = input.roles.flatMap((role) => role.waitlist.map((m, i) => `${i + 1}. ${member(m)} — ${role.name}`));
  if (waiting.length > 0) fields.push({ name: "Lista de espera", value: lines(waiting, "—") });
  if (input.roles.length === 0) fields.push({ name: "Roles", value: "Esse evento não tem nenhuma role configurada." });
  return fields;
}

/** Guia de roles + lista, respeitando o teto de campos do embed. */
function pushRoleFields(fields: EmbedField[], input: EventEmbedInput): void {
  const guide = roleGuideField(input);
  const list = roleFields(input);
  if (guide && fields.length + list.length < MAX_EMBED_FIELDS) fields.push(guide);
  fields.push(...foldRoleFields(list, MAX_EMBED_FIELDS - fields.length));
}

/**
 * Template pode ter até 30 roles e o Discord aceita 25 campos. Se as roles não cabem, as que sobram
 * vão para um campo só, com o nome e o prêmio de cada uma: nenhuma role some do embed.
 */
function foldRoleFields(list: EmbedField[], room: number): EmbedField[] {
  if (list.length <= room) return list;
  const kept = list.slice(0, room - 1);
  const rest = list.slice(room - 1);
  return [...kept, { name: "Mais roles", value: lines(rest.map((f) => `**${f.name}**\n${f.value}`), "—") }];
}

/**
 * Campo "Evento": Template, início, taxa e, quando alguma role paga, a condição de presença. Fica no
 * mesmo campo para não gastar um dos 25 campos. Cancelado não mostra a condição (`showPrize` falso).
 */
function eventField(input: EventEmbedInput, showPrize: boolean): EmbedField {
  const header = [
    input.templateName ? `Template: ${input.templateName}` : null,
    input.startsAt ? `Início: ${when(input.startsAt)}` : "Sem horário marcado",
    input.entryFee && input.entryFee > NO_ENTRY_FEE ? entryFeeLabel(input.entryFee) : null,
  ].filter(Boolean);
  const paysPrize = input.roles.some((r) => (r.buffunfaValue ?? 0n) > 0n);
  return { name: "Evento", value: [header.join(" · "), showPrize && paysPrize ? attendancePrizeNotice() : null].filter(Boolean).join("\n") };
}

function archivedFields(base: EmbedField[], input: EventEmbedInput): EmbedField[] {
  const fields = [...base, { name: "Situação", value: "Evento arquivado. Acabou e já foi fechado: os dados, a taxa e os splits não mudam mais." }];
  pushRoleFields(fields, input);
  return fields;
}

export function buildEventEmbed(input: EventEmbedInput): EmbedView {
  const view = buildEventBody(input);
  return {
    ...view,
    ...(input.pageUrl ? { titleUrl: input.pageUrl } : {}),
    buttons: withPageLink(view.buttons, input.pageUrl),
  };
}

function buildEventBody(input: EventEmbedInput): EmbedView {
  const open = input.status === "open";
  const cancelled = input.status === "cancelled";
  const archived = input.status === "archived";
  const fields: EmbedField[] = [eventField(input, !cancelled)];
  if (cancelled)
    return {
      title: eventTitle(input),
      description: input.description ?? undefined,
      color: EVENT_EMBED_COLORS.cancelled,
      fields: [...fields, { name: "Situação", value: `${eventCancelledText(input.cancelReason)} Todas as inscrições foram canceladas.` }],
      buttons: [],
    };
  if (archived)
    return {
      title: eventTitle(input),
      description: input.description ?? undefined,
      color: EVENT_EMBED_COLORS.archived,
      // A lista fica: o arquivamento fecha o evento, não apaga quem jogou. O que some é a ação.
      fields: archivedFields(fields, input),
      buttons: [],
    };
  if (!open) fields.push({ name: "Situação", value: `Evento ${eventStatusLabel(input.status)}. As inscrições não estão abertas.` });

  pushRoleFields(fields, input);

  const buttons: EmbedButton[] = input.roles.slice(0, MAX_EVENT_ROLE_BUTTONS).map((role) => ({
    customId: eventJoinButtonId(role.slotId),
    label: roleButtonLabel({ name: role.name, slots: role.slots, confirmed: role.confirmed.length }),
    style: freeSlots({ slots: role.slots, confirmed: role.confirmed.length }) > 0 ? ("primary" as const) : ("secondary" as const),
    disabled: !open,
  }));
  buttons.push({ customId: eventLeaveButtonId(input.eventId), label: "Sair", style: "danger", disabled: !open });

  return {
    title: eventTitle(input),
    description: input.description ?? undefined,
    color: EVENT_EMBED_COLORS[input.status],
    fields,
    buttons,
  };
}

/** Respostas efêmeras dos botões (PT-BR). Nunca dizem nada sobre quem clicou além do que ele já sabe. */
export const EVENT_BUTTON_REPLIES = {
  accountCreated: "Criamos sua conta no painel a partir do seu Discord. Use /registrar quando quiser cadastrar seu nick do Albion (ele só é necessário quando entrar a prata dos eventos).",
  notMember: "Você ainda não tem acesso de membro. Peça seu nick com /registrar e espere a staff aprovar.",
  invalid: "Botão inválido. Atualize a mensagem do evento e tente de novo.",
  notFound: "Esse evento não existe mais.",
  unknownRole: "Essa role saiu do evento. A mensagem foi atualizada.",
  notOpen: (status: EventStatus) => `As inscrições não estão abertas: o evento está ${eventStatusLabel(status)}.`,
  alreadyInRole: (role: string) => `Você já está em ${role}.`,
  notSignedUp: "Você não está inscrito neste evento.",
  confirmed: (role: string) => `Inscrição confirmada em ${role}.`,
  /** Cobrança feita: o membro vê o que saiu da conta dele no mesmo instante em que entra na lista (F6-13). */
  charged: (fee: bigint) => `Taxa de entrada: ${formatAmount(fee, "buffunfa")} debitados da sua carteira. Saindo antes do evento começar, a gente devolve.`,
  refunded: (fee: bigint) => `Taxa de entrada devolvida: ${formatAmount(fee, "buffunfa")}.`,
  insufficientFunds: (fee: bigint, balance: bigint) => insufficientEntryFeeMessage(fee, balance),
  waitlisted: (role: string, position: number) => `${role} está lotada: você entrou na lista de espera, na posição ${position}. Se abrir vaga, você sobe automaticamente.`,
  left: "Você saiu do evento.",
  failed: "Não consegui registrar sua inscrição. Tente de novo em instantes.",
} as const;
