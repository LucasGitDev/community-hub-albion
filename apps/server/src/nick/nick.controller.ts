import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Post, Req, Res } from "@nestjs/common";
import { getNickStatus, type DbHandle, type NickRequest } from "@albion-hub/db";
import type { NickRequestStatus } from "@albion-hub/shared";
import type { Request, Response } from "express";
import type { Env } from "../config/env.js";
import { DB_HANDLE } from "../db/db.module.js";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { isSameOriginRequest } from "../domain/auth.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { referralRefusalText } from "../domain/register-nick.js";

interface NickRequestDto {
  id: string;
  nick: string;
  status: NickRequestStatus;
  createdAt: string;
  updatedAt: string;
}

export interface MyNickResponse {
  gameNick: string | null;
  /** Falta dizer quem indicou para registrar o nick (TASK-123): o painel mostra o campo só quando true. */
  referralRequired: boolean;
  pending: NickRequestDto | null;
  /** Última decisão foi recusa: nick recusado, motivo e quando (TASK-013). Não expõe quem recusou. */
  lastRejection: { nick: string; note: string | null; decidedAt: string } | null;
}

const toRejection = (r: NickRequest | null): MyNickResponse["lastRejection"] =>
  r ? { nick: r.nick, note: r.decisionNote, decidedAt: r.decidedAt!.toISOString() } : null;

const toDto = (r: NickRequest): NickRequestDto => ({
  id: r.id,
  nick: r.nick,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const header = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Nick do próprio usuário (TASK-012). Decisão da staff: members/ (TASK-013). */
@Controller("me/nick")
export class NickController {
  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(AUTH_ENV) private readonly env: Env,
    @Inject(NickRegistrationService) private readonly registration: NickRegistrationService,
  ) {}

  @Get()
  @Authorize("read", "MemberRequest")
  async status(@CurrentAuth() auth: AuthorizedRequest["auth"], @Res({ passthrough: true }) res: Response): Promise<MyNickResponse> {
    res.setHeader("Cache-Control", "no-store");
    const { gameNick, pending, lastRejected } = await getNickStatus(this.handle.db, auth.user.id);
    return { gameNick, referralRequired: await this.registration.referralRequiredFor(auth.user.id), pending: pending ? toDto(pending) : null, lastRejection: toRejection(lastRejected) };
  }

  /**
   * Cria a solicitação pendente; se já houver uma, troca o nick dela (201 criada / 200 atualizada).
   * Nunca mexe no nick vigente nem nos papéis: continuam até a staff aprovar (Q31).
   */
  @Post()
  @Authorize("create", "MemberRequest")
  async request(
    @Req() req: Request,
    @CurrentAuth() auth: AuthorizedRequest["auth"],
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MyNickResponse> {
    if (!isSameOriginRequest({ origin: header(req.headers.origin), secFetchSite: header(req.headers["sec-fetch-site"]) }, this.env.PUBLIC_URL))
      throw new ForbiddenException("Requisição de outra origem recusada.");
    const input = (body as { nick?: unknown; referrerNick?: unknown } | null) ?? {};
    const referrerNick = typeof input.referrerNick === "string" ? input.referrerNick.trim() : "";
    // Mesmo caminho do /registrar no Discord (TASK-035): regra única no NickRegistrationService.
    const result = await this.registration.register(auth.user.id, input.nick, referrerNick ? { nick: referrerNick } : null);
    if (result.kind === "invalid") throw new BadRequestException(result.error);
    if (result.kind === "same_nick") throw new ConflictException("Esse já é o seu nick atual.");
    if (result.kind === "referral_required" || result.kind === "referrer_invalid" || result.kind === "referrer_self") {
      // Erro no campo de indicação: o painel mantém o que foi digitado e mostra a frase embaixo dele.
      throw new BadRequestException({ message: referralRefusalText(result, "panel"), field: "referrerNick" });
    }
    const { request, created, status: current } = result;
    res.status(created ? 201 : 200);
    res.setHeader("Cache-Control", "no-store");
    return { gameNick: current.gameNick, referralRequired: await this.registration.referralRequiredFor(auth.user.id), pending: toDto(request), lastRejection: toRejection(current.lastRejected) };
  }
}
