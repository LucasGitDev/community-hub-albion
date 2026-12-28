import { z } from "zod";
import { EVENT_TEMPLATE_DESCRIPTION_MAX, EVENT_TEMPLATE_NAME_MAX, firstIssue } from "./event-templates.js";
import type { EventFeeDto } from "./loot-split.js";
import type { Action } from "./permissions.js";

/**
 * Evento e sua máquina de estados (TASK-021, Q26). Máquina pura: mesma fonte para API, bot e painel.
 *
 * Fluxo: `draft → open → closed → running → finished → archived`, com `cancelled` alcançável de
 * qualquer estado antes de `finished`. Arestas que merecem nota:
 * - `open → running` existe porque Q26 diz que o start fecha a inscrição: quem clica em iniciar
 *   com o evento aberto não precisa fechar antes (o repo grava `closed_at` junto).
 * - `finished → archived` (TASK-044, Q26 revisada em 2026-09-16): `finished` encerra o **jogo**, não o
 *   trabalho — o caller ainda acerta os dados do evento, a taxa e os loot splits depois que a galera
 *   desloga. `archived` é o fim de fato: dali nada mais muda (ver `eventEditBlocked`).
 * - `cancelled → archived` **não** existe: cancelado já é um fim, e não tem nada pendente para fechar
 *   (as inscrições caíram junto e o evento não aceita split). Dois estados finais distintos dizem
 *   coisas diferentes — "terminou e foi fechado" e "não aconteceu" — e juntá-los só apagaria essa
 *   informação do histórico.
 * - não há volta (`archived → finished`, `running → open`...). `closed → open` **não** está na máquina:
 *   é a reabertura (TASK-094, ME7), que tem regras próprias (horário de início e de fechamento) e por
 *   isso sai por `reopenEvent`, nunca pela transição `open`. Reabrir depois do start bagunçaria a janela
 *   de presença (Q6), por isso só vale de `closed` e antes do início.
 */
export const EVENT_STATUSES = ["draft", "open", "closed", "running", "finished", "cancelled", "archived"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Estados terminais: nada sai deles. `finished` saiu daqui na TASK-044 — agora ele ainda vai para `archived`. */
export const TERMINAL_EVENT_STATUSES: readonly EventStatus[] = ["cancelled", "archived"];

/** Única fonte de verdade das arestas. Tudo que não está aqui é inválido. */
export const ALLOWED_EVENT_TRANSITIONS: Readonly<Record<EventStatus, readonly EventStatus[]>> = {
  draft: ["open", "cancelled"],
  open: ["closed", "running", "cancelled"],
  closed: ["running", "cancelled"],
  running: ["finished", "cancelled"],
  finished: ["archived"],
  cancelled: [],
  archived: [],
};

export function canTransition(from: EventStatus, to: EventStatus): boolean {
  return ALLOWED_EVENT_TRANSITIONS[from].includes(to);
}

/** Estados a partir dos quais o evento ainda pode ser cancelado (Q26: qualquer um antes de finished). */
export function canCancel(from: EventStatus): boolean {
  return canTransition(from, "cancelled");
}

/** Ações expostas na API/bot; cada uma leva a um estado. */
export const EVENT_TRANSITIONS = {
  open: "open",
  close: "closed",
  start: "running",
  finish: "finished",
  cancel: "cancelled",
  archive: "archived",
} as const satisfies Record<string, EventStatus>;

export type EventTransition = keyof typeof EVENT_TRANSITIONS;

/**
 * Permissão exigida por cada transição (Q13): abrir e fechar inscrição é edição do evento; start,
 * finish e cancel têm ação própria. A API decide com isso e o painel esconde o botão com o mesmo mapa,
 * então um botão visível é sempre um botão que a API aceita.
 */
export const EVENT_TRANSITION_ACTIONS: Readonly<Record<EventTransition, Action>> = {
  open: "update",
  close: "update",
  start: "start",
  finish: "finish",
  cancel: "cancel",
  archive: "archive",
};
export const EVENT_TRANSITION_NAMES = Object.keys(EVENT_TRANSITIONS) as EventTransition[];

export function isEventTransition(value: string): value is EventTransition {
  return Object.hasOwn(EVENT_TRANSITIONS, value);
}

const STATUS_LABELS: Record<EventStatus, string> = {
  draft: "rascunho",
  open: "com inscrições abertas",
  closed: "com inscrições fechadas",
  running: "em andamento",
  finished: "finalizado",
  cancelled: "cancelado",
  archived: "arquivado",
};

export const eventStatusLabel = (status: EventStatus) => STATUS_LABELS[status];

/**
 * 409 de qualquer escrita num evento arquivado (TASK-044, AC#2). Uma frase só, num lugar só: a API, o
 * bot e o painel dizem exatamente isso, então ninguém descobre a regra com três versões da história.
 */
export const EVENT_ARCHIVED_EDIT_ERROR = "Evento arquivado não pode mais ser editado.";

/**
 * Motivo pelo qual este evento não aceita mais edição, ou `null` quando aceita.
 *
 * É o guard único do arquivamento: mexer nos dados do evento, na lista de inscritos, na taxa ou nos
 * loot splits passa por aqui antes de tocar no banco. `finished` **não** bloqueia nada — Q26 (revisada
 * em 2026-09-16) diz que o acerto da prata acontece depois que o jogo acabou. O serviço de split da F5
 * (TASK-027/028) chama esta mesma função em vez de reescrever a regra.
 */
export function eventEditBlocked(status: EventStatus): string | null {
  return status === "archived" ? EVENT_ARCHIVED_EDIT_ERROR : null;
}

/** Mensagem PT-BR do 409: diz o estado atual e o que dá para fazer agora. */
export function transitionError(from: EventStatus, to: EventStatus): string {
  const next = ALLOWED_EVENT_TRANSITIONS[from];
  const base = `O evento está ${STATUS_LABELS[from]} e não pode ir para ${STATUS_LABELS[to]}.`;
  if (next.length === 0) return `${base} Esse é um estado final.`;
  return `${base} Daqui só dá para ir para: ${next.map((s) => STATUS_LABELS[s]).join(", ")}.`;
}

const uuid = (label: string) => z.uuid(`${label} inválido.`);

/** ISO 8601 vindo do JSON; vazio/ausente vira null. */
const optionalInstant = (label: string) =>
  z
    .iso.datetime({ offset: true, message: `${label} precisa ser uma data e hora válidas.` })
    .nullish()
    .transform((v) => (v ? new Date(v) : null));

const requiredText = (label: string, max: number) =>
  z
    .string({ error: `Digite ${label}.` })
    .trim()
    .min(1, `Digite ${label}.`)
    .max(max, `${label[0]!.toUpperCase()}${label.slice(1)} tem no máximo ${max} caracteres.`);

const optionalDescription = z
  .string()
  .trim()
  .max(EVENT_TEMPLATE_DESCRIPTION_MAX, `A descrição tem no máximo ${EVENT_TEMPLATE_DESCRIPTION_MAX} caracteres.`)
  .nullish()
  .transform((v) => (v ? v : null));

/** Frase única da ordem entre fechamento e início: criação, edição de horário e o repo dizem a mesma coisa. */
export const SIGNUPS_CLOSE_AFTER_START_ERROR = "As inscrições precisam fechar até o início do evento.";

/** Fechamento depois do início é o único par de horários inválido (com início e fechamento ambos marcados). */
export const signupsCloseAfterStart = (startsAt: Date | null, signupsCloseAt: Date | null): boolean => Boolean(startsAt && signupsCloseAt && signupsCloseAt > startsAt);

export const eventCreateSchema = z
  .object({
    templateId: uuid("Template"),
    name: requiredText("o nome do evento", EVENT_TEMPLATE_NAME_MAX),
    description: optionalDescription,
    /** Horário previsto de início; null = sem horário marcado (start manual). */
    startsAt: optionalInstant("O horário de início"),
    /** Fechamento automático da inscrição (AC#5); null = só fecha na mão ou no start. */
    signupsCloseAt: optionalInstant("O fechamento das inscrições"),
  })
  .superRefine((e, ctx) => {
    if (signupsCloseAfterStart(e.startsAt, e.signupsCloseAt)) ctx.addIssue({ code: "custom", path: ["signupsCloseAt"], message: SIGNUPS_CLOSE_AFTER_START_ERROR });
  });
export type EventCreateInput = z.output<typeof eventCreateSchema>;

/**
 * Horário que a edição manda (TASK-094, ME7). Cada campo é tri-estado: **ausente** = não mexe, `null` =
 * limpa, ISO = troca. Mesmas regras de formato da criação, mas sem o par de ordem aqui: quando só um
 * campo vem, o outro é o gravado, e a ordem é conferida no banco, com o evento travado.
 */
const scheduleInstant = (label: string) =>
  z
    .iso.datetime({ offset: true, message: `${label} precisa ser uma data e hora válidas.` })
    .nullable()
    .transform((v) => (v ? new Date(v) : null))
    .optional();

const eventScheduleFields = z.object({
  startsAt: scheduleInstant("O horário de início"),
  signupsCloseAt: scheduleInstant("O fechamento das inscrições"),
});

/** Edição de horário: pelo menos um campo. Ordem entre os dois é conferida aqui quando ambos vêm. */
export const eventScheduleSchema = eventScheduleFields
  .refine((e) => e.startsAt !== undefined || e.signupsCloseAt !== undefined, { message: "Informe o horário de início ou o fechamento das inscrições." })
  .superRefine((e, ctx) => {
    if (e.startsAt !== undefined && e.signupsCloseAt !== undefined && signupsCloseAfterStart(e.startsAt, e.signupsCloseAt))
      ctx.addIssue({ code: "custom", path: ["signupsCloseAt"], message: SIGNUPS_CLOSE_AFTER_START_ERROR });
  });
export type EventScheduleInput = z.output<typeof eventScheduleFields>;

/** Reabertura: horários opcionais, com a mesma tri-estado. Vazio é válido (reabre com o horário que já tem). */
export const eventReopenSchema = eventScheduleFields;
export type EventReopenInput = z.output<typeof eventReopenSchema>;

/** Data e hora no fuso de Brasília, para a timeline e o painel: `28/12/2026 14:30`. Sem fuso do processo. */
const BRASILIA_PARTS = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function formatBrasilia(date: Date): string {
  const parts = Object.fromEntries(BRASILIA_PARTS.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/**
 * Correção dos dados do evento depois que ele já existe (TASK-029, AC#2).
 *
 * Só nome e descrição: o template, as roles e os horários são a história do que aconteceu, e reescrevê-los
 * depois do jogo inventaria um evento que ninguém viveu. O que o caller precisa mesmo corrigir no acerto é
 * o nome que ficou errado e a observação que faltou. Vale enquanto `eventEditBlocked` deixar (Q26:
 * `finished` ainda corrige, `archived` não).
 */
export const eventUpdateSchema = z.object({
  name: requiredText("o nome do evento", EVENT_TEMPLATE_NAME_MAX),
  description: optionalDescription,
});
export type EventUpdateInput = z.output<typeof eventUpdateSchema>;

/** Motivo do cancelamento (TASK-025): opcional, mas é o que o inscrito lê no embed e no painel. */
export const EVENT_CANCEL_REASON_MAX = 300;

export const eventCancelSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(EVENT_CANCEL_REASON_MAX, `O motivo tem no máximo ${EVENT_CANCEL_REASON_MAX} caracteres.`)
    .nullish()
    .transform((v) => (v ? v : null)),
});
export type EventCancelInput = z.output<typeof eventCancelSchema>;

/**
 * Frase do cancelamento com o motivo, quando houver. Um lugar só: o embed do Discord e as duas telas
 * do painel dizem a mesma coisa, então ninguém descobre o cancelamento com duas versões da história.
 */
export function eventCancelledText(reason: string | null | undefined): string {
  if (!reason) return "Evento cancelado pelo caller.";
  // Fecha a frase quando quem escreveu não fechou: o texto seguinte ("Todas as inscrições...") emenda nele.
  return `Evento cancelado: ${/[.!?…]$/.test(reason) ? reason : `${reason}.`}`;
}

/**
 * Estados em que a taxa de entrada ainda pode mudar: enquanto ninguém pôde se inscrever (`draft`) e
 * enquanto a inscrição está aberta (`open`). A partir de `closed` a lista está formada e cobrada — um
 * preço novo valeria para quem já pagou o antigo, e o ledger não reescreve o que já aconteceu.
 */
export const ENTRY_FEE_EDITABLE_STATUSES: readonly EventStatus[] = ["draft", "open"];

export const entryFeeEditable = (status: EventStatus): boolean => ENTRY_FEE_EDITABLE_STATUSES.includes(status);

/** 409 de quem tenta mudar a taxa depois que a inscrição fechou. Um texto só, painel e API. */
export const entryFeeFrozenError = (status: EventStatus): string =>
  `O evento está ${STATUS_LABELS[status]}: a taxa de entrada só muda enquanto as inscrições estão abertas.`;

/** Horário muda até o evento começar: rascunho, aberto e fechado (TASK-094, ME7, AC#5). */
export const SCHEDULE_EDITABLE_STATUSES: readonly EventStatus[] = ["draft", "open", "closed"];

export const scheduleEditable = (status: EventStatus): boolean => SCHEDULE_EDITABLE_STATUSES.includes(status);

/** 409 de quem muda o horário depois que o evento começou (ou foi cancelado/arquivado). Um texto só. */
export const scheduleFrozenError = (status: EventStatus): string => `O evento está ${STATUS_LABELS[status]}: o horário só muda até o evento começar.`;

/** Reabrir é só de `closed` (TASK-094, ME7). 409 com o estado atual dito na frase. */
export const reopenError = (status: EventStatus): string => `O evento está ${STATUS_LABELS[status]}: só dá para reabrir inscrições fechadas.`;

/** Reabrir depois do início não faz sentido: a janela de presença já começou (Q6). */
export const REOPEN_STARTED_ERROR = "O horário de início já passou: só dá para reabrir inscrições antes do início. Ajuste o horário de início ou deixe sem horário.";

/**
 * Reabrir com o fechamento já passado fecharia de novo no próximo tick do agendador. Por isso a reabertura
 * exige um fechamento futuro ou nenhum, **na mesma chamada** (ME7, AC#4).
 */
export const REOPEN_CLOSING_PASSED_ERROR = "O fechamento das inscrições já passou: informe um fechamento futuro ou deixe sem horário de fechamento.";

export const eventTransferOwnerSchema = z.object({ ownerUserId: uuid("Novo owner") });
export type EventTransferOwnerInput = z.output<typeof eventTransferOwnerSchema>;

export const eventListQuerySchema = z.object({
  status: z.array(z.enum(EVENT_STATUSES)).nonempty().optional(),
  ownerUserId: uuid("Owner").optional(),
  templateId: uuid("Template").optional(),
});
export type EventListQuery = z.output<typeof eventListQuerySchema>;

/** Query string (`?status=open&status=closed`) → filtros; valor desconhecido vira 400. */
export function parseEventListQuery(query: Record<string, unknown>): { ok: true; filters: EventListQuery } | { ok: false; error: string } {
  const raw = query.status;
  const status = raw === undefined ? undefined : Array.isArray(raw) ? raw : [raw];
  const parsed = eventListQuerySchema.safeParse({ ...query, status });
  return parsed.success ? { ok: true, filters: parsed.data } : { ok: false, error: firstIssue(parsed.error) };
}

/** Vaga de role copiada do template no momento da criação (não muda se o template for editado depois). */
export interface EventRoleSlotDto {
  /** Id da vaga no evento (`event_role_slots.id`): é ele que o botão de inscrição carrega (TASK-022). */
  id: string;
  roleId: string | null;
  name: string;
  /**
   * Descrição da role no catálogo (TASK-039): lida ao vivo por `roleId`, não congelada na vaga.
   * Staff corrigir a descrição vale para evento já aberto. `null` quando a role saiu do catálogo.
   */
  description: string | null;
  slots: number;
  /**
   * Faixa de Buffunfa copiada do template junto com as vagas (F6-8) e o valor vigente dentro dela
   * (F6-9). Strings: bigint não existe em JSON (Q20). Editar o template depois não mexe aqui, pelo
   * mesmo motivo das vagas — o inscrito não pode ver o prêmio mudar por baixo dele.
   */
  buffunfaMin: string;
  buffunfaMax: string;
  buffunfaValue: string;
}

export interface EventDto {
  id: string;
  /** Código visual (TASK-061), sem o `#`: nasce na criação e nunca muda. */
  code: string;
  templateId: string;
  templateName: string | null;
  name: string;
  description: string | null;
  status: EventStatus;
  ownerUserId: string;
  /** Nick de quem manda no evento, pronto pro painel não ter que buscar usuário por id (TASK-023). */
  ownerNick: string | null;
  createdByUserId: string | null;
  voiceChannelId: string | null;
  /**
   * Canal onde a presença foi medida (TASK-027, Q6). `voiceChannelId` volta a ser null quando o bot
   * apaga o canal no finish; este fica, porque o loot split nasce depois do finish.
   */
  presenceChannelId: string | null;
  /** Taxa do evento (TASK-027): herdada do template na criação, editável até o arquivamento (Q26). */
  fee: EventFeeDto;
  /**
   * Taxa de entrada em Buffunfa (TASK-058, F6-12), em string (Q20). Copiada do template na criação e
   * definida pelo caller **até as inscrições fecharem** (`entryFeeEditable`): depois disso, mexer nela
   * mudaria o preço de uma lista que já foi cobrada. `"0"` = entrada gratuita.
   */
  entryFee: string;
  /** Mensagem do embed de inscrição no Discord (TASK-022); null enquanto o evento não foi publicado. */
  discordMessageId: string | null;
  startsAt: string | null;
  signupsCloseAt: string | null;
  openedAt: string | null;
  closedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
  /** Quando o evento foi arquivado (TASK-044); a partir daqui nada mais muda. */
  archivedAt: string | null;
  /** Motivo do cancelamento (TASK-025); null quando não foi cancelado ou ninguém escreveu nada. */
  cancelReason: string | null;
  roles: EventRoleSlotDto[];
  totalSlots: number;
  /** Quando a Buffunfa por presença foi paga (TASK-057); a partir daqui os valores por role não mudam mais. */
  buffunfaPaidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EventOwnerChangeDto {
  fromUserId: string | null;
  toUserId: string;
  changedByUserId: string | null;
  changedAt: string;
}
