import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Query, Res, UseGuards } from "@nestjs/common";
import {
  asSubject,
  eventJoinSchema,
  eventSignupCandidatesQuerySchema,
  eventSignupLateSchema,
  eventSignupMoveSchema,
  eventStatusLabel,
  firstIssue,
  formatAmount,
  insufficientEntryFeeMessage,
  isUuid,
  type EventDto,
  type EventMemberDto,
  type EventSignupCandidateDto,
  type EventSignupDto,
  type EventSignupListItemDto,
} from "@albion-hub/shared";
import type { Response } from "express";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import { assertEventEditable } from "./archived.guard.js";
import { EventSignupsService } from "./event-signups.service.js";
import { EventsService } from "./events.service.js";

type Auth = AuthorizedRequest["auth"];

/** Mensagens PT-BR das recusas; as mesmas regras aparecem no botão do Discord com outra roupa. */
const SIGNUP_ERRORS = {
  unknownRole: "Essa role não é desse evento. Atualize a página e escolha de novo.",
  alreadyInRole: "Você já está nessa role.",
  notSignedUp: "Essa pessoa não está inscrita neste evento.",
  alreadyThere: "A inscrição já está exatamente onde você pediu.",
  roleFull: "Essa role está lotada. Tire alguém dela antes de colocar mais gente.",
  notOpen: (status: string) => `As inscrições não estão abertas: o evento está ${status}.`,
  frozen: (status: string) => `O evento está ${status}: a lista não muda mais.`,
  /** Com o evento em andamento a lista é outra: a vaga livre é preenchida pelo caller, sem sugerir espera (TASK-093, item 7). */
  roleFullRunning: "Essa role está lotada. Abra mais uma vaga nela ou tire alguém antes.",
  waitlistWhileRunning: "Com o evento em andamento não existe espera. Para tirar a pessoa do evento, use Tirar do evento.",
  insufficientFunds: (fee: bigint) => `Essa pessoa não tem Buffunfa suficiente para a taxa de ${formatAmount(fee, "buffunfa")}.`,
  alreadySignedUpLate: "Essa pessoa já está inscrita neste evento. Use a troca de role.",
  unknownMember: "Membro não encontrado.",
  addNotRunning: (status: string) => `Inscrever no meio da call só com o evento em andamento. Agora o evento está ${status}.`,
  removeNotRunning: (status: string) => `Tirar alguém da lista só com o evento em andamento. Agora o evento está ${status}.`,
  onlyOwnerOrStaff: "Só o owner do evento ou a staff pode mexer na lista de inscritos.",
  onlyStaffOutsideCall: "Só a staff adiciona quem não está na call do evento.",
  banned: (reason: string) => `Esta conta está banida e não pode se inscrever em eventos. Motivo: ${reason}`,
} as const;

/**
 * Inscrição em evento pela API (TASK-022, Q27). Mesmo serviço dos botões do Discord (doc-002).
 * Membro entra e sai da própria inscrição (`join Event`); mover terceiro é `update Event`, ou seja
 * owner do evento (caller) ou staff — nunca o próprio inscrito se promovendo.
 */
@Controller("events")
export class EventSignupsController {
  constructor(
    @Inject(EventSignupsService) private readonly signups: EventSignupsService,
    @Inject(EventsService) private readonly events: EventsService,
  ) {}

  /** 404 antes de qualquer checagem de dono: não vaza a existência de ids. */
  private async load(id: string) {
    if (!isUuid(id)) throw new BadRequestException("Id do evento inválido.");
    const event = await this.events.get(id);
    if (!event) throw new NotFoundException("Evento não encontrado.");
    return event;
  }

  /** Quem edita a lista: dono do evento ou staff. Usado antes de qualquer mensagem de estado (TASK-093, item 10). */
  private canEdit(event: EventDto, auth: Auth): boolean {
    return auth.ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));
  }

  /** Lista + nome de exibição de cada pessoa citada (inscritos e owner), para o painel não mostrar uuid (TASK-023). */
  @Get(":id/signups")
  @Authorize("read", "Event")
  async list(@Param("id") id: string, @Res({ passthrough: true }) res: Response, @CurrentAuth() auth: Auth): Promise<{ signups: EventSignupListItemDto[]; members: EventMemberDto[] }> {
    const event = await this.load(id);
    res.setHeader("Cache-Control", "no-store");
    const signups = await this.signups.list(event.id);
    const members = await this.signups.members([event.ownerUserId, ...signups.map((s) => s.userId)]);
    if (!this.canEdit(event, auth)) return { signups, members };
    // `chargeOnAccept` só para quem edita e só na espera: diz se aceitar agora cobra a taxa, para a tela avisar antes (TASK-093).
    const charging = new Set(await this.signups.acceptCharges(event.id));
    return { signups: signups.map((s) => (s.status === "waitlist" ? { ...s, chargeOnAccept: charging.has(s.id) } : s)), members };
  }

  /** Entra na role (ou troca). Quem entra é sempre a sessão, nunca um id vindo do corpo (AC#3). */
  @Post(":id/signups")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("join", "Event")
  async join(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventSignupDto> {
    const parsed = eventJoinSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(firstIssue(parsed.error));
    const event = await this.load(id);
    assertEventEditable(event);
    const result = await this.signups.join(event.id, auth.user.id, parsed.data.slotId);
    if (result.ok) return result.signup;
    // Banido não se inscreve (TASK-050). Na prática o AuthorizeGuard já barrou antes; esta é a trava do
    // serviço, que vale também para qualquer caminho que não passe pelo guard.
    if (result.reason === "banned") throw new ForbiddenException(`Sua conta está banida e não pode se inscrever em eventos. Motivo: ${result.banReason}`);
    if (result.reason === "not_open") throw new ConflictException(SIGNUP_ERRORS.notOpen(eventStatusLabel(result.status)));
    // Taxa de entrada maior que o saldo (TASK-058, AC#2): a inscrição inteira é recusada, e a
    // mensagem diz quanto falta em vez de só avisar que faltou.
    if (result.reason === "insufficient_funds") throw new ConflictException(insufficientEntryFeeMessage(result.fee, result.balance));
    if (result.reason === "unknown_role") throw new BadRequestException(SIGNUP_ERRORS.unknownRole);
    if (result.reason === "already_in_role") throw new ConflictException(SIGNUP_ERRORS.alreadyInRole);
    throw new NotFoundException("Evento não encontrado.");
  }

  @Delete(":id/signups/me")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("join", "Event")
  async leave(@Param("id") id: string, @CurrentAuth() auth: Auth): Promise<EventSignupDto> {
    const event = await this.load(id);
    assertEventEditable(event);
    const result = await this.signups.leave(event.id, auth.user.id);
    if (result.ok) return result.signup;
    if (result.reason === "not_open") throw new ConflictException(SIGNUP_ERRORS.notOpen(eventStatusLabel(result.status)));
    if (result.reason === "not_signed_up") throw new ConflictException("Você não está inscrito neste evento.");
    throw new NotFoundException("Evento não encontrado.");
  }

  /** Caller/owner (ou staff) move um inscrito entre role e espera (AC#4). */
  @Patch(":id/signups/:userId")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize()
  async move(@Param("id") id: string, @Param("userId") userId: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventSignupDto> {
    if (!isUuid(userId)) throw new BadRequestException("Id do membro inválido.");
    const parsed = eventSignupMoveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(firstIssue(parsed.error));
    const event = await this.load(id);
    assertEventEditable(event);
    if (!auth.ability.can("update", asSubject("Event", { ownerId: event.ownerUserId })))
      throw new ForbiddenException("Só o owner do evento ou a staff pode mexer na lista de inscritos.");
    const target = parsed.data.target === "waitlist" ? ({ kind: "waitlist" } as const) : ({ kind: "role", slotId: parsed.data.slotId } as const);
    const result = await this.signups.move(event.id, userId, target, auth.user.id);
    if (result.ok) return result.signup;
    if (result.reason === "banned") throw new ForbiddenException(SIGNUP_ERRORS.banned(result.banReason));
    if (result.reason === "closed_event") throw new ConflictException(SIGNUP_ERRORS.frozen(eventStatusLabel(result.status)));
    if (result.reason === "unknown_role") throw new BadRequestException(SIGNUP_ERRORS.unknownRole);
    if (result.reason === "not_signed_up") throw new ConflictException(SIGNUP_ERRORS.notSignedUp);
    if (result.reason === "already_there") throw new ConflictException(SIGNUP_ERRORS.alreadyThere);
    if (result.reason === "waitlist_while_running") throw new ConflictException(SIGNUP_ERRORS.waitlistWhileRunning);
    if (result.reason === "insufficient_funds") throw new ConflictException(SIGNUP_ERRORS.insufficientFunds(result.fee));
    if (result.reason === "role_full") throw new ConflictException(event.status === "running" ? SIGNUP_ERRORS.roleFullRunning : SIGNUP_ERRORS.roleFull);
    throw new NotFoundException("Evento não encontrado.");
  }

  /**
   * Aceita quem não está na lista, com o evento em andamento (TASK-093, item 4). Mesma regra da pergunta
   * do bot: cobra a taxa (ou reaproveita a que não foi estornada) e a presença começa agora. Ordem das
   * checagens: corpo, depois dono/staff (403 antes de qualquer mensagem sobre o estado), depois o evento.
   * A resposta nunca traz o saldo da pessoa (PE17).
   */
  @Post(":id/signups/late")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize()
  async addLate(@Param("id") id: string, @Body() body: unknown, @CurrentAuth() auth: Auth): Promise<EventSignupDto> {
    const parsed = eventSignupLateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(firstIssue(parsed.error));
    const event = await this.load(id);
    if (!this.canEdit(event, auth)) throw new ForbiddenException(SIGNUP_ERRORS.onlyOwnerOrStaff);
    assertEventEditable(event);
    const result = await this.signups.addLate({ eventId: event.id, userId: parsed.data.userId, slotId: parsed.data.slotId, actorUserId: auth.user.id });
    if (result.ok) return result.signup;
    if (result.reason === "banned") throw new ForbiddenException(SIGNUP_ERRORS.banned(result.banReason));
    if (result.reason === "unknown_user") throw new NotFoundException(SIGNUP_ERRORS.unknownMember);
    if (result.reason === "already_signed_up") throw new ConflictException(SIGNUP_ERRORS.alreadySignedUpLate);
    if (result.reason === "not_running") throw new ConflictException(SIGNUP_ERRORS.addNotRunning(eventStatusLabel(result.status)));
    if (result.reason === "not_in_call") throw new ForbiddenException(SIGNUP_ERRORS.onlyStaffOutsideCall);
    if (result.reason === "unknown_role") throw new BadRequestException(SIGNUP_ERRORS.unknownRole);
    if (result.reason === "role_full") throw new ConflictException(SIGNUP_ERRORS.roleFullRunning);
    if (result.reason === "insufficient_funds") throw new ConflictException(SIGNUP_ERRORS.insufficientFunds(result.fee));
    throw new NotFoundException("Evento não encontrado.");
  }

  /**
   * Busca de quem o dono ou a staff pode aceitar agora (TASK-093). Ordem: dono/staff primeiro (403 para os
   * outros, sem dizer nada sobre o evento), depois `q`, depois o estado. Só com o evento em andamento.
   * A resposta traz só { userId, name, chargeOnAdd } por pessoa. Não é a busca de membros da staff: o caller
   * não tem `members:view`, e esta rota existe para ele.
   */
  @Get(":id/signups/candidates")
  @Authorize()
  async candidates(
    @Param("id") id: string,
    @Query("q") q: string | undefined,
    @Res({ passthrough: true }) res: Response,
    @CurrentAuth() auth: Auth,
  ): Promise<{ candidates: EventSignupCandidateDto[] }> {
    const event = await this.load(id);
    if (!this.canEdit(event, auth)) throw new ForbiddenException(SIGNUP_ERRORS.onlyOwnerOrStaff);
    const parsed = eventSignupCandidatesQuerySchema.safeParse({ q });
    if (!parsed.success) throw new BadRequestException(firstIssue(parsed.error));
    if (event.status !== "running") throw new ConflictException(SIGNUP_ERRORS.addNotRunning(eventStatusLabel(event.status)));
    res.setHeader("Cache-Control", "no-store");
    return { candidates: await this.signups.addCandidates(event.id, parsed.data.q, auth.user.id) };
  }

  /**
   * Tira um inscrito (confirmado ou da espera) com o evento em andamento (TASK-093, item 5). A linha fica no
   * histórico como cancelada, sem devolução de taxa (F6-13) e sem promover ninguém da espera.
   * Esta rota vem **depois** de `DELETE :id/signups/me`: o Express casa na ordem de declaração.
   */
  @Delete(":id/signups/:userId")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize()
  async remove(@Param("id") id: string, @Param("userId") userId: string, @CurrentAuth() auth: Auth): Promise<EventSignupDto> {
    if (!isUuid(userId)) throw new BadRequestException("Id do membro inválido.");
    const event = await this.load(id);
    if (!this.canEdit(event, auth)) throw new ForbiddenException(SIGNUP_ERRORS.onlyOwnerOrStaff);
    assertEventEditable(event);
    const result = await this.signups.remove(event.id, userId, auth.user.id);
    if (result.ok) return result.signup;
    if (result.reason === "not_running") throw new ConflictException(SIGNUP_ERRORS.removeNotRunning(eventStatusLabel(result.status)));
    if (result.reason === "not_signed_up") throw new ConflictException(SIGNUP_ERRORS.notSignedUp);
    throw new NotFoundException("Evento não encontrado.");
  }
}
