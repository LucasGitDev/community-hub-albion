import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Put, Res, UseGuards } from "@nestjs/common";
import { dmNoticesPreferenceSchema, type MyNotificationsDto } from "@albion-hub/shared";
import type { Response } from "express";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import { MemberNotificationPreferencesService } from "./member-notification-preferences.service.js";

type Auth = AuthorizedRequest["auth"];

/**
 * Avisos no privado do próprio membro (TASK-109, decisão 4). O dono é sempre a sessão: a rota não tem id de usuário
 * nem no caminho nem no corpo, então ninguém muda a preferência de outra pessoa. A gravação passa pelo SameOriginGuard,
 * como as outras gravações do painel.
 */
@Controller("me/notifications")
export class MyNotificationsController {
  constructor(@Inject(MemberNotificationPreferencesService) private readonly preferences: MemberNotificationPreferencesService) {}

  @Get()
  @Authorize("read", "MemberRequest")
  async mine(@CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response): Promise<MyNotificationsDto> {
    res.setHeader("Cache-Control", "no-store");
    const enabled = await this.preferences.get(auth.user.id);
    if (enabled === null) throw new NotFoundException("Conta não encontrada.");
    return { dmNoticesEnabled: enabled };
  }

  @Put()
  @UseGuards(SameOriginGuard)
  @Authorize("read", "MemberRequest")
  async update(@Body() body: unknown, @CurrentAuth() auth: Auth, @Res({ passthrough: true }) res: Response): Promise<MyNotificationsDto> {
    const parsed = dmNoticesPreferenceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? "Preferência inválida.");
    const enabled = await this.preferences.set(auth.user.id, parsed.data.dmNoticesEnabled);
    if (enabled === null) throw new NotFoundException("Conta não encontrada.");
    res.setHeader("Cache-Control", "no-store");
    return { dmNoticesEnabled: enabled };
  }
}
