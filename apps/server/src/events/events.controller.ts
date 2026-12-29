import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import {
  asSubject,
  entryFeeEditable,
  entryFeeFrozenError,
  eventCancelSchema,
  eventReopenSchema,
  eventRoleSlotsSchema,
  eventRoleAddSchema,
  eventRoleRenameSchema,
  roleLimitError,
  roleListFrozenError,
  roleNameTakenError,
  roleRemoveBlockedError,
  roleRemoveLastError,
  eventCreateSchema,
  eventEntryFeeSchema,
  eventScheduleSchema,
  eventUpdateSchema,
  eventTransferOwnerSchema,
  firstIssue,
  isEventTransition,
  parseEventListQuery,
  REOPEN_CLOSING_PASSED_ERROR,
  REOPEN_STARTED_ERROR,
  reopenError,
  roleSlotsFrozenError,
  roleSlotsReductionError,
  scheduleEditable,
  scheduleFrozenError,
  SIGNUPS_CLOSE_AFTER_START_ERROR,
  transitionError,
  EVENT_PAGE_NOT_FOUND,
  EVENT_TRANSITIONS,
  EVENT_TRANSITION_ACTIONS,
  type Action,
  type EventDto,
  type EventPageDto,
  type EventOccupancyDto,
  type EventOwnerChangeDto,
  type EventSignupDto,
} from "@albion-hub/shared";
import type { Response } from "express";
import type { z } from "zod";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import { EVENT_SUMMON_REPLIES, type SummonOutcome } from "../domain/event-summon.js";
import { assertEventEditable } from "./archived.guard.js";
import { EVENT_SUMMONER, type EventSummoner } from "./event-summoner.token.js";
import { EventSignupsService } from "./event-signups.service.js";
import { EventsService } from "./events.service.js";

type Auth = AuthorizedRequest["auth"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_NOT_FOUND = "Role não encontrada neste evento.";

function parseId(id: string): string {
  if (!UUID.test(id)) throw new BadRequestException("Id do evento inválido.");
  return id;
}

function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException(firstIssue(parsed.error));
  return parsed.data;
}

/**
 * Eventos e máquina de estados (TASK-021, Q9/Q21/Q26).
 * Criar: caller e staff. Transições: owner do evento ou staff (regra CASL com condição `ownerId`).
 * Transferir owner: só staff (`manage`). Ler: qualquer membro.
 */
@Controller("events")
export class EventsController {
  constructor(
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(EventSignupsService) private readonly signups: EventSignupsService,
    @Optional() @Inject(EVENT_SUMMONER) private readonly summons: EventSummoner | null = null,
  ) {}

  /** 404 em vez de 403 quando o evento não existe: não vaza a existência de ids. */
  private async load(id: string): Promise<EventDto> {
    const event = await this.events.get(parseId(id));
    if (!event) throw new NotFoundException("Evento não encontrado.");
    return event;
  }

  private assertCan(auth: Auth, action: Action, event: EventDto): void {
    if (!auth.ability.can(action, asSubject("Event", { ownerId: event.ownerUserId })))
      throw new ForbiddenException("Só o owner do evento ou a staff pode fazer isso.");
  }

  /**
   * Tudo que o painel desenha numa tela numa chamada só (TASK-023, AC#4): os eventos, quantas vagas de
   * cada role já foram ocupadas e a inscrição de quem está olhando. É este endpoint que o polling repete,
   * então ele evita de propósito uma chamada por evento.
   */
  @Get()
  @Authorize("read", "Event")
  async list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: Auth,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ events: EventDto[]; occupancy: EventOccupancyDto[]; mySignups: EventSignupDto[] }> {
    const parsed = parseEventListQuery(query);
    if (!parsed.ok) throw new BadRequestException(parsed.error);
    res.setHeader("Cache-Control", "no-store");
    const events = await this.events.list(parsed.filters);
    const ids = events.map((e) => e.id);
    const [occupancy, mySignups] = await Promise.all([this.signups.occupancy(ids), this.signups.mine(auth.user.id, ids)]);
    return { events, occupancy, mySignups };
  }

  @Get(":id")
  @Authorize("read", "Event")
  async detail(@Param("id") id: string, @Res({ passthrough: true }) res: Response): Promise<EventDto> {
    res.setHeader("Cache-Control", "no-store");
    return this.load(id);
  }

  /**
   * Página própria do evento (TASK-110): o que a tela desenha numa chamada só, no mesmo formato da listagem,
   * para um evento. Lista de inscritos e nomes saem do mesmo `roster` da lista de inscritos, então quem vê a
   * página vê o que já vê na lista. Id que não é uuid, evento inexistente e evento sem acesso dão a mesma 404.
   * `Authorize()` sem policy de propósito: o 403 do guard seria uma resposta diferente da 404 de "sem acesso".
   */
  @Get(":id/page")
  @Authorize()
  async page(@Param("id") id: string, @Res({ passthrough: true }) res: Response, @CurrentAuth() auth: Auth): Promise<EventPageDto> {
    res.setHeader("Cache-Control", "no-store");
    const event = UUID.test(id) ? await this.events.get(id) : null;
    if (!event || !auth.ability.can("read", asSubject("Event", { ownerId: event.ownerUserId }))) throw new NotFoundException(EVENT_PAGE_NOT_FOUND);
    const canEdit = auth.ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));
    const [occupancy, mySignups, roster] = await Promise.all([this.signups.occupancy([event.id]), this.signups.mine(auth.user.id, [event.id]), this.signups.roster(event, canEdit)]);
    return { event, occupancy, mySignups, ...roster };
  }

  @Get(":id/owner-history")
  @Authorize("read", "Event")
  async ownerHistory(@Param("id") id: string): Promise<{ history: EventOwnerChangeDto[] }> {
    const event = await this.load(id);
    return { history: await this.events.ownerHistory(event.id) };
  }

  /** Só caller e staff criam (Q9); quem cria vira owner (Q21, AC#1/AC#2). */
  @Post()
  @UseGuards(SameOriginGuard)
  @Authorize("create", "Event")
  async create(@Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const result = await this.events.create(parseBody(eventCreateSchema, body), auth.user.id);
    if (result.ok) return result.event;
    if (result.reason === "unknown_template") throw new BadRequestException("Esse template não existe mais. Atualize a página e escolha de novo.");
    throw new ConflictException("Esse template está inativo. Reative ou escolha outro para criar o evento.");
  }

  /**
   * Corrige os dados do evento depois que ele já existe (TASK-029, AC#2).
   *
   * Existe porque o acerto acontece **depois** do jogo: Q26 (revisada) mantém `finished` editável, e
   * até esta task não havia nenhum caminho para arrumar o nome que saiu errado. `update` em `Event` é
   * do owner (condição `ownerId`) e da staff; evento arquivado recusa com a frase única do
   * arquivamento, conferida antes de qualquer escrita.
   */
  @Patch(":id")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async update(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    const updated = await this.events.update(event.id, parseBody(eventUpdateSchema, body), auth.user.id);
    if (!updated) throw new NotFoundException("Evento não encontrado.");
    return updated;
  }

  /**
   * Taxa de entrada em Buffunfa (TASK-058, F6-12). **Sem teto**: quem calibra o filtro do conteúdo
   * disputado é o caller, e um limite escrito aqui só apareceria como surpresa na hora errada.
   *
   * Vale enquanto as inscrições estão abertas (`entryFeeEditable`). Depois disso, mudar o preço
   * mudaria o que já foi cobrado de quem entrou — e o ledger não reescreve lançamento (só estorna).
   */
  @Patch(":id/entry-fee")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async setEntryFee(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const { entryFee } = parseBody(eventEntryFeeSchema, body);
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (!entryFeeEditable(event.status)) throw new ConflictException(entryFeeFrozenError(event.status));
    const updated = await this.events.setEntryFee(event.id, entryFee, auth.user.id);
    if (!updated) throw new NotFoundException("Evento não encontrado.");
    return updated;
  }

  /**
   * Vagas de uma role do evento já criado (TASK-091, ME1 a ME5). `update` em `Event`: owner ou staff, o
   * mesmo corte da taxa. Muda em rascunho, aberto, fechado e em andamento; finalizado, cancelado e
   * arquivado recusam. Reduzir abaixo dos confirmados recusa com a frase que diz quantos precisam sair.
   * Role de outro evento é 404: o id da role não vaza para o evento errado.
   */
  @Patch(":id/roles/:slotId/slots")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async setRoleSlots(@Param("id") id: string, @Param("slotId") slotId: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const input = parseBody(eventRoleSlotsSchema, body);
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (!UUID.test(slotId)) throw new NotFoundException(ROLE_NOT_FOUND);
    const result = await this.events.setRoleSlots(event.id, slotId, input.slots, auth.user.id);
    if (result.ok) return result.event;
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "unknown_role") throw new NotFoundException(ROLE_NOT_FOUND);
    if (result.reason === "not_editable") throw new ConflictException(roleSlotsFrozenError(result.status));
    throw new ConflictException(roleSlotsReductionError(result));
  }

  /**
   * Adiciona uma role ao evento já criado (TASK-092, ME6): do catálogo ou com nome livre, com vagas e
   * prêmio. Mesmo corte de "Mudar vagas" (`update` em `Event`, owner ou staff) e os mesmos estados: rascunho,
   * aberto, fechado e em andamento. Nome repetido e o limite de botões do embed são 409 com a frase.
   */
  @Post(":id/roles")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async addRole(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const input = parseBody(eventRoleAddSchema, body);
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (input.roleId !== undefined && !UUID.test(input.roleId)) throw new NotFoundException("Role do catálogo não encontrada.");
    const result = await this.events.addRole(event.id, input, auth.user.id);
    if (result.ok) return this.load(event.id);
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "unknown_catalog_role") throw new NotFoundException("Role do catálogo não encontrada.");
    if (result.reason === "not_editable") throw new ConflictException(roleListFrozenError(result.status));
    if (result.reason === "name_taken") throw new ConflictException(roleNameTakenError(result.name));
    throw new ConflictException(roleLimitError());
  }

  /**
   * Renomeia uma role do evento (TASK-092, ME6). Mantém vaga e inscritos; quem está inscrito vê o nome novo.
   * Role de outro evento ou já tirada é 404, como a de "Mudar vagas".
   */
  @Patch(":id/roles/:slotId")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async renameRole(@Param("id") id: string, @Param("slotId") slotId: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const input = parseBody(eventRoleRenameSchema, body);
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (!UUID.test(slotId)) throw new NotFoundException(ROLE_NOT_FOUND);
    const result = await this.events.renameRole(event.id, slotId, input.name, auth.user.id);
    if (result.ok) return this.load(event.id);
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "unknown_role") throw new NotFoundException(ROLE_NOT_FOUND);
    if (result.reason === "not_editable") throw new ConflictException(roleListFrozenError(result.status));
    throw new ConflictException(roleNameTakenError(result.name));
  }

  /**
   * Tira uma role do evento (TASK-092, ME6). Com inscrição ativa (confirmada ou na espera) recusa com 409
   * dizendo quantas pessoas mover; a última role do evento também recusa. Nada apaga: o histórico de quem
   * saiu continua na lista de inscrições canceladas.
   */
  @Delete(":id/roles/:slotId")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async removeRole(@Param("id") id: string, @Param("slotId") slotId: string, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (!UUID.test(slotId)) throw new NotFoundException(ROLE_NOT_FOUND);
    const result = await this.events.removeRole(event.id, slotId, auth.user.id);
    if (result.ok) return this.load(event.id);
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "unknown_role") throw new NotFoundException(ROLE_NOT_FOUND);
    if (result.reason === "not_editable") throw new ConflictException(roleListFrozenError(result.status));
    if (result.reason === "has_signups") throw new ConflictException(roleRemoveBlockedError(result));
    throw new ConflictException(roleRemoveLastError());
  }

  /**
   * Início e fechamento das inscrições (TASK-094, ME7). Mesmo corte de "Mudar vagas": `update` em `Event`,
   * com a condição de dono, para o caller e a staff. Vale em rascunho, aberto e fechado. Em andamento,
   * finalizado, cancelado e arquivado recusam com 409 dizendo o estado. Fechamento depois do início é 400.
   * Cada campo é ausente (não mexe), `null` (limpa) ou uma data.
   */
  @Patch(":id/schedule")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async setSchedule(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const input = parseBody(eventScheduleSchema, body);
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    if (!scheduleEditable(event.status)) throw new ConflictException(scheduleFrozenError(event.status));
    const result = await this.events.changeSchedule(event.id, input, auth.user.id);
    if (result.ok) return result.edit.event;
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "not_editable") throw new ConflictException(scheduleFrozenError(result.status));
    throw new BadRequestException(SIGNUPS_CLOSE_AFTER_START_ERROR);
  }

  /**
   * Reabre inscrições fechadas antes do início (TASK-094, ME7). Mantém confirmados, espera e taxas: nada é
   * cobrado nem devolvido. Só de `closed` (409 com o estado). Fechamento já passado exige um horário novo
   * ou `null` **na mesma chamada**, senão reabriria para fechar de novo no próximo tick (409). Início já
   * passado também recusa (409). Mesmo corte de "Mudar vagas".
   */
  @Post(":id/reopen")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async reopen(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const input = parseBody(eventReopenSchema, body ?? {});
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    assertEventEditable(event);
    const result = await this.events.reopen(event.id, input, auth.user.id);
    if (result.ok) return result.event;
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "not_closed") throw new ConflictException(reopenError(result.status));
    if (result.reason === "started") throw new ConflictException(REOPEN_STARTED_ERROR);
    if (result.reason === "closing_passed") throw new ConflictException(REOPEN_CLOSING_PASSED_ERROR);
    throw new BadRequestException(SIGNUPS_CLOSE_AFTER_START_ERROR);
  }

  /**
   * `open`, `close`, `start`, `finish`, `cancel`, `archive`. Transição fora da máquina → 409 PT-BR
   * (AC#3), então evento finalizado não volta a ser cancelado e evento arquivado não vai a lugar nenhum. Só `cancel` lê o corpo, para guardar o motivo (TASK-025);
   * nas outras o corpo é ignorado de propósito, em vez de virar 400 por um campo que não existe ali.
   */
  @Post(":id/transitions/:transition")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize()
  async transition(@Param("id") id: string, @Param("transition") transition: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    if (!isEventTransition(transition)) throw new BadRequestException("Ação de evento desconhecida.");
    const event = await this.load(id);
    this.assertCan(auth, EVENT_TRANSITION_ACTIONS[transition], event);
    const reason = transition === "cancel" ? parseBody(eventCancelSchema, body ?? {}).reason : null;
    const result = await this.events.transition(event.id, transition, auth.user.id, reason);
    if (result.ok) return result.event;
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    // Precondição de negócio recusou (hoje: split em rascunho barrando o arquivamento, AC#4).
    if (result.reason === "blocked") throw new ConflictException(result.message);
    throw new ConflictException(transitionError(result.from, EVENT_TRANSITIONS[transition]));
  }

  /**
   * Chama no privado quem confirmou e não está na call (TASK-087, PE15, AC#4). É a **mesma** ação do
   * menu da call e do início do evento: este endpoint não conhece a lista de espera, nem o intervalo de
   * 5 minutos, nem a queda para menção — tudo isso é do `EventSummoner`.
   *
   * Sem bot ligado (e2e, instância só de API) o token não existe e a resposta é 503 com texto claro,
   * mesmo padrão do import de membros: chamar no privado é Discord, e sem Discord não há o que fazer.
   */
  @Post(":id/summon")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Event")
  async summon(@Param("id") id: string, @CurrentAuth() auth: Auth): Promise<SummonOutcome> {
    const event = await this.load(id);
    this.assertCan(auth, "update", event);
    if (!this.summons) throw new ServiceUnavailableException(EVENT_SUMMON_REPLIES.unavailable);
    const result = await this.summons.summon(event.id, auth.user.id);
    if (result.ok) return result.outcome;
    if (result.reason === "not_found") throw new NotFoundException(EVENT_SUMMON_REPLIES.notFound);
    if (result.reason === "denied") throw new ForbiddenException(EVENT_SUMMON_REPLIES.denied);
    throw new ConflictException(result.reason === "no_channel" ? EVENT_SUMMON_REPLIES.noChannel : EVENT_SUMMON_REPLIES.notRunning);
  }

  /**
   * Transferência de owner: só staff (`manage`), com histórico (Q21, AC#4). Vale até o evento ser
   * arquivado — a taxa e as sobras vão para o owner, e o acerto só acaba no `archived` (TASK-044).
   */
  @Post(":id/owner")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("manage", "Event")
  async transferOwner(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventDto> {
    const { ownerUserId } = parseBody(eventTransferOwnerSchema, body);
    const event = await this.load(id);
    assertEventEditable(event);
    const result = await this.events.transferOwner(event.id, ownerUserId, auth.user.id);
    if (result.ok) return result.event;
    if (result.reason === "not_found") throw new NotFoundException("Evento não encontrado.");
    if (result.reason === "unknown_user") throw new BadRequestException("Esse usuário não existe.");
    if (result.reason === "same_owner") throw new ConflictException("Essa pessoa já é o owner do evento.");
    throw new ConflictException("O evento foi cancelado ou arquivado: não dá para trocar o owner.");
  }
}
