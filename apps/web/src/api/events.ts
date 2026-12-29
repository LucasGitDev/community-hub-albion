import type {
  EventCreateInput,
  EventDto,
  EventMemberDto,
  EventPageDto,
  EventSignupCandidateDto,
  EventSignupDto,
  EventSignupListItemDto,
  EventStatus,
  EventTransition,
  SummonOutcome,
} from "@albion-hub/shared";
import type { EventBoard } from "@/lib/events";
import { api } from "./http";

/** API de eventos e inscrições (TASK-021/022) vista pelo painel (TASK-023). */

/** Uma chamada só por tela: eventos + ocupação de cada vaga + minha inscrição. É ela que o polling repete. */
export const fetchEventBoard = (status?: readonly EventStatus[]): Promise<EventBoard> =>
  api<EventBoard>(`/api/events${status && status.length > 0 ? `?${status.map((s) => `status=${s}`).join("&")}` : ""}`);

/** Página de um evento (TASK-110): o que a tela desenha numa chamada, no formato da lista. 404 = sem acesso ou inexistente. */
export const fetchEventPage = (eventId: string): Promise<EventPageDto> => api<EventPageDto>(`/api/events/${eventId}/page`);

/** Lista completa de um evento, com o nick de cada pessoa (tela do caller). Quem edita recebe `chargeOnAccept` na espera. */
export const fetchEventRoster = (eventId: string): Promise<{ signups: EventSignupListItemDto[]; members: EventMemberDto[] }> =>
  api(`/api/events/${eventId}/signups`);

export const createEvent = (body: Omit<EventCreateInput, "startsAt" | "signupsCloseAt"> & { startsAt: string | null; signupsCloseAt: string | null }): Promise<EventDto> =>
  api("/api/events", { method: "POST", body: JSON.stringify(body) });

/** `reason` só é guardado no cancelamento (TASK-025); as outras transições ignoram o corpo. */
export const transitionEvent = (eventId: string, transition: EventTransition, reason?: string): Promise<EventDto> =>
  api(`/api/events/${eventId}/transitions/${transition}`, { method: "POST", body: JSON.stringify({ reason: reason || null }) });

/**
 * Chama no privado quem confirmou e não está na call (TASK-087, PE15). Mesma ação do menu da call no
 * Discord; o servidor é quem decide quem recebe e respeita o intervalo de 5 minutos por pessoa.
 */
export const summonEventAbsentees = (eventId: string): Promise<SummonOutcome> => api(`/api/events/${eventId}/summon`, { method: "POST" });

/** Correção dos dados do evento no acerto (TASK-029, AC#2). Arquivado recusa com 409 do servidor. */
export const updateEvent = (eventId: string, body: { name: string; description: string | null }): Promise<EventDto> =>
  api(`/api/events/${eventId}`, { method: "PATCH", body: JSON.stringify(body) });

/**
 * Início e fechamento das inscrições (TASK-094, ME7). Corpo só com o que mudou: ausente não mexe, `null`
 * limpa, ISO troca. A API recusa com 409 (estado) e 400 (ordem) com a frase pronta; o painel mostra a frase.
 */
export const changeEventSchedule = (eventId: string, body: { startsAt?: string | null; signupsCloseAt?: string | null }): Promise<EventDto> =>
  api(`/api/events/${eventId}/schedule`, { method: "PATCH", body: JSON.stringify(body) });

/**
 * Reabre inscrições fechadas antes do início (TASK-094, ME7). Confirmados, espera e taxas ficam como estão.
 * Mesmo corpo da mudança de horário; a API exige fechamento futuro ou nenhum na mesma chamada.
 */
export const reopenEvent = (eventId: string, body: { startsAt?: string | null; signupsCloseAt?: string | null }): Promise<EventDto> =>
  api(`/api/events/${eventId}/reopen`, { method: "POST", body: JSON.stringify(body) });

/**
 * Taxa de entrada em Buffunfa (TASK-058). Vai como string, como todo valor inteiro do projeto (Q20).
 * A API recusa com 409 depois que as inscrições fecham, mesmo que a tela deixe o campo à vista.
 */
export const setEventEntryFee = (eventId: string, entryFee: bigint): Promise<EventDto> =>
  api(`/api/events/${eventId}/entry-fee`, { method: "PATCH", body: JSON.stringify({ entryFee: entryFee.toString() }) });

/**
 * Vagas de uma role do evento já criado (TASK-091). A API recusa com 409 a frase de quem precisa sair
 * antes, ou de estado que não aceita mudança; o painel mostra essa frase tal qual.
 */
export const setEventRoleSlots = (eventId: string, slotId: string, slots: number): Promise<EventDto> =>
  api(`/api/events/${eventId}/roles/${slotId}/slots`, { method: "PATCH", body: JSON.stringify({ slots }) });

/** Adiciona uma role ao evento já criado (TASK-092): do catálogo (`roleId`) ou com nome livre; prêmio em string. */
export const addEventRole = (eventId: string, body: { roleId?: string; name?: string; slots: number; buffunfaValue: string }): Promise<EventDto> =>
  api(`/api/events/${eventId}/roles`, { method: "POST", body: JSON.stringify(body) });

/** Renomeia a role do evento (TASK-092). Quem está inscrito vê o nome novo; o histórico guarda o antigo. */
export const renameEventRole = (eventId: string, slotId: string, name: string): Promise<EventDto> =>
  api(`/api/events/${eventId}/roles/${slotId}`, { method: "PATCH", body: JSON.stringify({ name }) });

/** Tira a role do evento (TASK-092). A API recusa com 409 quando há gente inscrita; a frase diz quantas mover. */
export const removeEventRole = (eventId: string, slotId: string): Promise<EventDto> => api(`/api/events/${eventId}/roles/${slotId}`, { method: "DELETE" });

export const transferEventOwner = (eventId: string, ownerUserId: string): Promise<EventDto> =>
  api(`/api/events/${eventId}/owner`, { method: "POST", body: JSON.stringify({ ownerUserId }) });

export const joinEvent = (eventId: string, slotId: string): Promise<EventSignupDto> =>
  api(`/api/events/${eventId}/signups`, { method: "POST", body: JSON.stringify({ slotId }) });

export const leaveEvent = (eventId: string): Promise<EventSignupDto> => api(`/api/events/${eventId}/signups/me`, { method: "DELETE" });

/** Caller/owner move alguém entre role e espera (Q27). */
export const moveEventSignup = (eventId: string, userId: string, target: { target: "waitlist" } | { target: "role"; slotId: string }): Promise<EventSignupDto> =>
  api(`/api/events/${eventId}/signups/${userId}`, { method: "PATCH", body: JSON.stringify(target) });

/**
 * Quem o dono ou a staff pode aceitar com o evento em andamento (TASK-093). `q` vai aparado e com 2 a 64
 * caracteres; a API recusa fora disso e a tela já não chama. Sem resultado, a lista vem vazia.
 */
export const searchEventCandidates = (eventId: string, q: string): Promise<{ candidates: EventSignupCandidateDto[] }> =>
  api(`/api/events/${eventId}/signups/candidates?q=${encodeURIComponent(q)}`);

/** Aceita quem não estava na lista, com o evento em andamento (TASK-093). A API cobra a taxa, se houver. */
export const addLateEventSignup = (eventId: string, userId: string, slotId: string): Promise<EventSignupDto> =>
  api(`/api/events/${eventId}/signups/late`, { method: "POST", body: JSON.stringify({ userId, slotId }) });

/** Tira um inscrito do evento em andamento. Não devolve taxa e não promove ninguém da espera (TASK-093). */
export const removeEventSignup = (eventId: string, userId: string): Promise<EventSignupDto> => api(`/api/events/${eventId}/signups/${userId}`, { method: "DELETE" });
