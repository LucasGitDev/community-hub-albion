import { type DynamicModule, Module } from "@nestjs/common";
import type { Env } from "../config/env.js";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { AuthorizeGuard } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import { SessionService } from "../auth/session.service.js";
import { MemberNotificationPreferencesService } from "./member-notification-preferences.service.js";
import { MyNotificationsController } from "./my-notifications.controller.js";

/**
 * Rotas `/api/me/notifications` (TASK-109). Ficam fora do bot: a preferência existe com o bot desligado também.
 * Os providers de auth se repetem aqui pelo mesmo motivo do `EconomyModule`: os guards dos controllers precisam ser
 * resolvíveis no contexto deste módulo.
 */
@Module({})
export class MemberNotificationsModule {
  static register(env: Env): DynamicModule {
    return {
      module: MemberNotificationsModule,
      controllers: [MyNotificationsController],
      providers: [{ provide: AUTH_ENV, useValue: env }, SessionService, AuthorizeGuard, SameOriginGuard, MemberNotificationPreferencesService],
    };
  }
}
