import {
  NO_ENTRY_FEE,
  ALLOWED_EVENT_TRANSITIONS,
  EVENT_TRANSITIONS,
  EVENT_TRANSITION_ACTIONS,
  entryFeeEditable,
  eventEditBlocked,
  roleBuffunfaEditable,
  roleSlotsEditable,
  freeSlots,
  scheduleEditable,
  type AppAbility,
  type EventDto,
  type EventMemberDto,
  type EventOccupancyDto,
  type EventSignupDto,
  type EventStatus,
  type EventTransition,
} from "@albion-hub/shared";
import { asSubject } from "@albion-hub/shared";

/**
 * Regras do painel de eventos (TASK-023). Tudo aqui é função pura: a tela só desenha o resultado,
 * e o teste cobre a regra sem precisar de navegador.
 */

/** O que a listagem devolve numa chamada só (o endpoint que o polling repete). */
export interface EventBoard {
  events: EventDto[];
  occupancy: EventOccupancyDto[];
  mySignups: EventSignupDto[];
}

/**
 * Faixas da tela do membro, na ordem em que interessam a quem chega: o que está rolando agora, o que
 * dá pra entrar agora, o que vem depois e, por último, o histórico.
 */
export type EventGroup = "running" | "open" | "upcoming" | "done";

const GROUP_OF: Record<EventStatus, EventGroup> = {
  running: "running",
  open: "open",
  draft: "upcoming",
  closed: "upcoming",
  finished: "done",
  cancelled: "done",
  archived: "done",
};

const eventGroup = (status: EventStatus): EventGroup => GROUP_OF[status];

/** Agrupa mantendo a ordem de entrada dentro de cada faixa (a API já manda do mais novo pro mais velho). */
export function groupEvents(events: readonly EventDto[]): Record<EventGroup, EventDto[]> {
  const groups = { running: [], open: [], upcoming: [], done: [] } as Record<EventGroup, EventDto[]>;
  for (const event of events) groups[eventGroup(event.status)].push(event);
  return groups;
}

/** Minha inscrição ativa num evento (só existe uma por evento, garantida pelo banco). */
export const mySignupFor = (eventId: string, mine: readonly EventSignupDto[]): EventSignupDto | null =>
  mine.find((s) => s.eventId === eventId && s.status !== "cancelled") ?? null;

/** Uma role do evento pronta pra desenhar: vagas, espera e onde eu estou. */
export interface RoleView {
  slotId: string;
  name: string;
  /** O que se espera de quem pega a role (TASK-039); null quando ninguém escreveu. */
  description: string | null;
  slots: number;
  confirmed: number;
  waitlist: number;
  free: number;
  full: boolean;
  /** `confirmed` ou `waitlist` quando a minha inscrição é nesta role. */
  mine: "confirmed" | "waitlist" | null;
  /** Minha posição na espera desta role (0 quando não estou esperando). */
  myPosition: number;
  /** Prêmio em Buffunfa da role (TASK-090); zero = não paga. Bigint, como o resto da tela de valores. */
  buffunfaValue: bigint;
}

export function roleViews(event: EventDto, occupancy: readonly EventOccupancyDto[], mine: EventSignupDto | null): RoleView[] {
  return event.roles.map((role) => {
    const count = occupancy.find((o) => o.eventId === event.id && o.slotId === role.id);
    const confirmed = count?.confirmed ?? 0;
    const isMine = mine?.slotId === role.id && mine.status !== "cancelled";
    return {
      slotId: role.id,
      name: role.name,
      description: role.description,
      slots: role.slots,
      confirmed,
      waitlist: count?.waitlist ?? 0,
      free: freeSlots({ slots: role.slots, confirmed }),
      full: freeSlots({ slots: role.slots, confirmed }) === 0,
      mine: isMine ? (mine.status as "confirmed" | "waitlist") : null,
      myPosition: isMine && mine.status === "waitlist" ? mine.position : 0,
      buffunfaValue: BigInt(role.buffunfaValue),
    };
  });
}

/** Quanto do evento já encheu: o número que faz a pessoa querer entrar antes de lotar. */
export function eventFill(roles: readonly RoleView[]): { confirmed: number; total: number; percent: number; waitlist: number } {
  const total = roles.reduce((sum, r) => sum + r.slots, 0);
  const confirmed = roles.reduce((sum, r) => sum + Math.min(r.confirmed, r.slots), 0);
  return { confirmed, total, waitlist: roles.reduce((sum, r) => sum + r.waitlist, 0), percent: total === 0 ? 0 : Math.round((confirmed / total) * 100) };
}

/** Frase da minha situação no evento, do jeito que se fala: "Tank, confirmado" / "Healer, 2º na espera". */
export function mySignupLabel(signup: EventSignupDto | null): string | null {
  if (!signup || signup.status === "cancelled") return null;
  return signup.status === "confirmed" ? `${signup.roleName}, confirmado` : `${signup.roleName}, ${signup.position}º na espera`;
}

/** Entrar e sair é só com a inscrição aberta (Q26): fora disso o botão nem aparece. */
export const canJoinEvent = (event: EventDto): boolean => event.status === "open";

/**
 * Ações de estado que cabem agora (AC#3): precisa ser uma aresta da máquina (Q26) **e** o papel de
 * quem olha precisa permitir naquele evento (owner ou staff, Q9/Q21). A API refaz a mesma checagem.
 */
export function availableTransitions(event: EventDto, ability: AppAbility): EventTransition[] {
  const subject = asSubject("Event", { ownerId: event.ownerUserId });
  return (Object.keys(EVENT_TRANSITIONS) as EventTransition[]).filter(
    (t) => ALLOWED_EVENT_TRANSITIONS[event.status].includes(EVENT_TRANSITIONS[t]) && ability.can(EVENT_TRANSITION_ACTIONS[t], subject),
  );
}

/** Mexer na lista de inscritos é `update Event`: owner do evento ou staff, e só antes do evento rodar. */
export const canManageRoster = (event: EventDto, ability: AppAbility): boolean =>
  (event.status === "open" || event.status === "closed") && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Chamar quem não entrou na call é `update Event` (owner ou staff), e **só com o evento em andamento**
 * (TASK-087, PE15): antes de começar não existe call para onde chamar, e depois de acabar o chamado
 * seria um privado sobre um evento que já terminou. A API refaz a checagem e devolve 403/409.
 */
export const canSummonAbsentees = (event: EventDto, ability: AppAbility): boolean =>
  event.status === "running" && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Mudar as vagas de uma role é `update Event` (owner ou staff) em rascunho, aberto, fechado ou em
 * andamento (TASK-091, ME3). Finalizado, cancelado e arquivado ficam só de leitura; a API recusa igual.
 */
export const canEditRoleSlots = (event: EventDto, ability: AppAbility): boolean =>
  roleSlotsEditable(event.status) && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Mudar início e fechamento é `update Event` (owner ou staff) em rascunho, aberto e fechado (TASK-094, ME7).
 * Em andamento, finalizado, cancelado e arquivado o botão nem aparece; a API recusa com 409 igual.
 */
export const canEditSchedule = (event: EventDto, ability: AppAbility): boolean =>
  scheduleEditable(event.status) && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/** Reabrir inscrições fechadas é `update Event` (owner ou staff) e só sai de `closed` (TASK-094, ME7). */
export const canReopenEvent = (event: EventDto, ability: AppAbility): boolean =>
  event.status === "closed" && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Mexer na taxa de entrada é `update Event` (owner ou staff) **enquanto as inscrições estão abertas**
 * (TASK-058, `entryFeeEditable`). Depois disso a lista já foi cobrada, e um preço novo valeria para
 * quem pagou o antigo. A API refaz a mesma checagem e devolve 409.
 */
export const canSetEntryFee = (event: EventDto, ability: AppAbility): boolean =>
  entryFeeEditable(event.status) && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Prêmio por role na Central (TASK-090, ME1): quem distribui o evento — caller dono ou staff, o mesmo
 * `distribute` que a API de Buffunfa exige — muda o valor em qualquer estado aceito, até a Buffunfa ser
 * paga. Cancelado e arquivado não mudam; a API devolve 409 com a mesma regra.
 */
export const canEditRolePrize = (event: EventDto, ability: AppAbility): boolean =>
  roleBuffunfaEditable(event.status) && event.buffunfaPaidAt === null && ability.can("distribute", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Trocar o dono é `manage Event`: só staff (Q21). Vale até o evento ser arquivado: a taxa e as sobras
 * vão para o owner e o acerto acontece depois do jogo, então `finished` ainda troca (TASK-044, AC#2).
 */
export const canTransferOwner = (event: EventDto, ability: AppAbility): boolean =>
  !eventEditBlocked(event.status) && event.status !== "cancelled" && ability.can("manage", asSubject("Event", { ownerId: event.ownerUserId }));

export const nickOf = (userId: string, members: readonly EventMemberDto[]): string => members.find((m) => m.userId === userId)?.nick ?? "Membro";

/** Nick do jogo aprovado de quem está na lista, ou nulo: é o único que vira `/invite` (TASK-119, NJ4). */
export const gameNickOf = (userId: string, members: readonly EventMemberDto[]): string | null => members.find((m) => m.userId === userId)?.gameNick ?? null;

/** Intervalo do polling (doc-002: v1 sem realtime). 10s é rápido o bastante pra uma chamada de evento. */
export const POLL_INTERVAL_MS = 10_000;

/**
 * Quanto esperar até a próxima atualização. Aba escondida não agenda nada (`null`): ninguém está
 * olhando e o servidor agradece. Erro seguido aumenta o intervalo até 1 min, pra não martelar uma API
 * que já está com problema.
 */
export function nextPollDelay(options: { visible: boolean; failures?: number }): number | null {
  if (!options.visible) return null;
  const failures = options.failures ?? 0;
  return Math.min(POLL_INTERVAL_MS * 2 ** failures, 60_000);
}

/** Endereço da página de um evento (TASK-110). Quem chama manda o id, nunca texto livre. */
export const eventPagePath = (eventId: string): string => `/eventos/${eventId}`;

const EVENT_PAGE_PATH = /^\/eventos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Destino de login vindo do `state` do roteador: só a página de um evento. Qualquer outra coisa vira null e
 * o login segue para a carteira. A API valida de novo; isto só evita mandar lixo para ela.
 */
export const safeEventPagePath = (value: unknown): string | null => (typeof value === "string" && EVENT_PAGE_PATH.test(value) ? value : null);

const relativeFmt = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });

/** "em 2 horas" / "há 3 dias" de um horário em relação a `now`. Passa de hora em hora e de dia em dia. */
export function relativeStart(iso: string, now: number): string {
  const minutes = Math.round((new Date(iso).getTime() - now) / 60_000);
  const abs = Math.abs(minutes);
  if (abs < 60) return relativeFmt.format(minutes, "minute");
  if (abs < 60 * 24) return relativeFmt.format(Math.round(minutes / 60), "hour");
  return relativeFmt.format(Math.round(minutes / (60 * 24)), "day");
}

/**
 * Quanto falta em Buffunfa para entrar agora (null = não falta, ou a carteira ainda não respondeu). Quem já
 * está inscrito já pagou, então não entra nessa conta. Usado pela lista e pela página do evento.
 */
export function missingBuffunfaFor(event: EventDto, signup: EventSignupDto | null, buffunfa: bigint | null): bigint | null {
  const entryFee = BigInt(event.entryFee);
  return entryFee > NO_ENTRY_FEE && !signup && buffunfa !== null && buffunfa < entryFee ? entryFee - buffunfa : null;
}
