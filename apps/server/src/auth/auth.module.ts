import { type DynamicModule, Module } from "@nestjs/common";
import type { Env } from "../config/env.js";
import { AdminMemberProfileController } from "../admin/admin-member-profile.controller.js";
import { AdminMembersController } from "../admin/admin-members.controller.js";
import { AdminUsersController } from "../admin/admin-users.controller.js";
import { BlacklistController } from "../admin/blacklist.controller.js";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { MemberBanController } from "../admin/member-ban.controller.js";
import { ReferralsController } from "../admin/referrals.controller.js";
import { BAN_ROLE_BUDGET_MS, BanRoleRemovalService, DEFAULT_BAN_ROLE_BUDGET_MS } from "../members/ban-role-removal.service.js";
import { MemberBanService } from "../members/member-ban.service.js";
import { DISCORD_GUILD_GATEWAY, type DiscordGuildGateway } from "../bot/discord-guild.gateway.js";
import { MEMBER_IMPORTER, type MemberImporter } from "../members/member-importer.token.js";
import { AUTH_ENV, AuthController } from "./auth.controller.js";
import { AuthorizeGuard } from "./authorize.js";
import { DevLoginController } from "./dev-login.controller.js";
import { RolesController } from "./roles.controller.js";
import { SameOriginGuard } from "./same-origin.guard.js";
import { SessionService } from "./session.service.js";
import { DISCORD_OAUTH_CLIENT, FetchDiscordOAuthClient } from "./discord-oauth.client.js";

@Module({})
export class AuthModule {
  /**
   * `memberImporter` só é passado por teste: em produção o BotModule (global) fornece o MEMBER_IMPORTER,
   * e sem bot o endpoint responde 503 pelo token opcional.
   */
  static register(env: Env, memberImporter?: MemberImporter, discordGuild?: DiscordGuildGateway): DynamicModule {
    return {
      module: AuthModule,
      // Dev login só existe quando habilitado (env proíbe em produção).
      controllers: [AuthController, RolesController, AdminUsersController, AdminMembersController, AdminMemberProfileController, MemberBanController, BlacklistController, ReferralsController, ...(env.AUTH_DEV_LOGIN ? [DevLoginController] : [])],
      providers: [
        { provide: AUTH_ENV, useValue: env },
        SessionService,
        AuthorizeGuard,
        SameOriginGuard,
        MemberBanService,
        BlacklistService,
        BanRoleRemovalService,
        { provide: BAN_ROLE_BUDGET_MS, useValue: DEFAULT_BAN_ROLE_BUDGET_MS },
        ...(memberImporter ? [{ provide: MEMBER_IMPORTER, useValue: memberImporter }] : []),
        // Dublê do Discord só em teste; em produção a porta vem do BotModule (global, exportada).
        ...(discordGuild ? [{ provide: DISCORD_GUILD_GATEWAY, useValue: discordGuild }] : []),
        { provide: DISCORD_OAUTH_CLIENT, useValue: new FetchDiscordOAuthClient({ clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET }) },
      ],
      exports: [SessionService, AuthorizeGuard],
    };
  }
}
