import { type DynamicModule, Logger, Module } from "@nestjs/common";
import type { Env } from "../config/env.js";
import { AUTH_ENV } from "../auth/auth.controller.js";
import { AuthorizeGuard } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import { SessionService } from "../auth/session.service.js";
import { FetchAlbionPlayerLookup } from "../domain/albion-lookup.js";
import { AppSettingsService, albionRegionOf } from "../settings/app-settings.service.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";
import { AccountService } from "./account.service.js";
import { AlbionCheckService } from "./albion-check.service.js";
import { NickDecisionService } from "./nick-decision.service.js";
import { NickRegistrationService } from "./nick-registration.service.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { NickRequestService } from "./nick-request.service.js";
import { OfficialNickService } from "./official-nick.service.js";
import { ReferralService } from "./referral.service.js";
import { StaffNickRequestsController } from "./staff-nick-requests.controller.js";
import { StaffNickSyncController } from "./staff-nick-sync.controller.js";

/** Entrada de membros pela staff (TASK-013). Exporta os serviços de pedido/decisão (com hooks) para bot/embed (TASK-014/015). */
@Module({})
export class MembersModule {
  static register(env: Env): DynamicModule {
    return {
      module: MembersModule,
      global: true,
      controllers: [StaffNickRequestsController, StaffNickSyncController],
      providers: [{ provide: AUTH_ENV, useValue: env }, SessionService, AuthorizeGuard, SameOriginGuard,
        AccountService,
        AlbionCheckService,
        NickCorrectionService,
        NickDecisionService,
        NickRequestService,
        NickRegistrationService,
        OfficialNickService,
        ReferralService,
        // Região vem de Configurações (TASK-122), lida a cada consulta: trocar no painel vale sem reiniciar.
        { provide: ALBION_PLAYER_LOOKUP, useFactory: (settings: AppSettingsService) => new FetchAlbionPlayerLookup({
            region: () => albionRegionOf(settings.get("ALBION_REGION")),
            onUnavailable: (reason) => new Logger("AlbionPlayerLookup").warn(`API do Albion indisponível: ${reason}`),
          }), inject: [AppSettingsService] },
      ],
      exports: [AccountService, AlbionCheckService, NickCorrectionService, NickDecisionService, NickRequestService, NickRegistrationService, OfficialNickService, ReferralService, ALBION_PLAYER_LOOKUP],
    };
  }
}
