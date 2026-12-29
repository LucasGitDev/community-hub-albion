import { type DynamicModule, Logger, Module } from "@nestjs/common";
import { NecordModule } from "necord";
import type { Env } from "../config/env.js";
import { type ApplicationFlagsReader, readApplicationFlags, resolveGatewayIntents } from "./bot-intents.js";
import { DISCORD_GUILD_GATEWAY, DISCORD_GUILD_ID, DiscordJsGuildGateway } from "./discord-guild.gateway.js";
import { DISCORD_GUILD_MEMBERS_GATEWAY, DiscordJsGuildMembersGateway } from "./discord-guild-members.gateway.js";
import { BUFFUNFA_EMOJI_FILE, BUFFUNFA_EMOJI_GATEWAY, BUFFUNFA_EMOJI_ID, BuffunfaEmojiService, DiscordJsGuildEmojiGateway } from "./buffunfa-emoji.service.js";
import { DISCORD_MEMBER_ROLE_ID, DiscordMemberSync } from "./discord-member-sync.service.js";
import { DiscordNickSync } from "./discord-nick-sync.js";
import { NICK_CORRECTION_SYNC } from "../members/nick-correction-sync.token.js";
import { NickSyncRetryService } from "./nick-sync-retry.service.js";
import { NICK_SYNC_RETRIER } from "../members/nick-sync-retrier.token.js";
import { DiscordMemberImportService } from "../members/discord-member-import.service.js";
import { MEMBER_IMPORTER } from "../members/member-importer.token.js";
import { EventEmbedService } from "./event-embed.service.js";
import { EventSignupInteractions } from "./event-signup.interactions.js";
import { DISCORD_EVENT_CATEGORY_ID, DISCORD_WAITING_VOICE_CHANNEL_ID, DiscordJsEventVoiceGateway, EVENT_VOICE_GATEWAY } from "./event-voice.gateway.js";
import { EventVoiceService } from "./event-voice.service.js";
import { EventCallInteractions } from "./event-call.interactions.js";
import { MEMBER_ACCESS_HOOK } from "../members/member-access.hook.js";
import { DEFAULT_EVENT_CALL_TIMING, EVENT_CALL_TIMING, EventCallLockService } from "./event-call-lock.service.js";
import { EventSummonService, SUMMON_CLOCK } from "./event-summon.service.js";
import { EVENT_SUMMONER } from "../events/event-summoner.token.js";
import { DEFAULT_LATE_SIGNUP_BATCH_MS, EventLateSignupService, LATE_SIGNUP_BATCH_MS } from "./event-late-signup.service.js";
import { EventLateSignupInteractions } from "./event-late-signup.interactions.js";
import { EventCommand } from "./event.command.js";
import { ImportMembersCommand } from "./import-members.command.js";
import { DISCORD_EVENTS_CHANNEL_ID, DiscordJsEventsChannelGateway, EVENTS_CHANNEL_GATEWAY } from "./events-channel.gateway.js";
import { NickEmbedInteractions } from "./nick-embed.interactions.js";
import { NickStaffEmbedService } from "./nick-staff-embed.service.js";
import { PingCommand } from "./ping.command.js";
import { ReferralCommand } from "./referral.command.js";
import { RegisterNickCommand } from "./register-nick.command.js";
import { SALDO_PUBLIC_URL, SaldoCommand } from "./saldo.command.js";
import { ReadyListener } from "./ready.listener.js";
import { DISCORD_STAFF_CHANNEL_ID, DiscordJsStaffChannelGateway, STAFF_CHANNEL_GATEWAY } from "./staff-channel.gateway.js";
import { VoiceBootListener } from "./voice-boot.listener.js";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, VOICE_HEARTBEAT_INTERVAL_MS, VoiceHeartbeatService } from "./voice-heartbeat.service.js";
import { VOICE_CLOCK, VoiceTrackingService } from "./voice-tracking.service.js";
import { VOICE_GUILD_ID, VoiceListener } from "./voice.listener.js";
import { BLACKLIST_MURAL } from "../blacklist/blacklist-mural.token.js";
import { BlacklistMuralService, BLACKLIST_MURAL_CLOCK, BLACKLIST_MURAL_INTERVAL_MS, DEFAULT_BLACKLIST_MURAL_INTERVAL_MS } from "./blacklist-mural.service.js";
import { BlacklistMuralBootListener } from "./blacklist-mural-boot.listener.js";
import { BLACKLIST_ALERT_GATEWAY, DiscordJsBlacklistAlertGateway } from "./blacklist-alert.gateway.js";
import { BLACKLIST_ALERT_CLOCK, BLACKLIST_ALERT_PUBLIC_URL, BlacklistAlertService } from "./blacklist-alert.service.js";
import { BlacklistJoinListener } from "./blacklist-join.listener.js";
import { BlacklistCommand, BlacklistEntryAutocomplete } from "./blacklist.command.js";
import { DISCORD_BLACKLIST_CHANNEL_ID, DiscordJsBlacklistMuralGateway, MURAL_CHANNEL_GATEWAY } from "./blacklist-mural.gateway.js";
import { DiscordJsWelcomeGateway, WELCOME_GATEWAY, WELCOME_PUBLIC_URL } from "./welcome-dm.gateway.js";
import { WelcomeInteractions } from "./welcome-dm.interactions.js";
import { WelcomeListener } from "./welcome-dm.listener.js";
import { DiscordJsMemberDmGateway } from "./member-dm.gateway.js";
import { MEMBER_DM_GATEWAY } from "../notifications/member-notifier.service.js";
import { STALE_WITHDRAWAL_GATEWAY, DiscordJsStaleWithdrawalGateway } from "./stale-withdrawal.gateway.js";

@Module({})
export class BotModule {
  static register(
    env: Pick<
      Env,
      | "DISCORD_TOKEN"
      | "GUILD_ID"
      | "DISCORD_MEMBER_ROLE_ID"
      | "DISCORD_STAFF_CHANNEL_ID"
      | "DISCORD_EVENTS_CHANNEL_ID"
      | "DISCORD_WAITING_VOICE_CHANNEL_ID"
      | "DISCORD_EVENT_CATEGORY_ID"
      | "DISCORD_BUFFUNFA_EMOJI_ID"
      | "BUFFUNFA_EMOJI_FILE"
      | "DISCORD_BLACKLIST_CHANNEL_ID"
    > & {
      /** Link do painel nas boas-vindas (TASK-120): opcional aqui, o embed só deixa de citar o link sem ela. */
      PUBLIC_URL?: string;
    },
    // Dublê da leitura das flags da aplicação (TASK-120): só testes passam; em produção lê o Discord.
    options: { readApplicationFlags?: ApplicationFlagsReader } = {},
  ): DynamicModule {
    if (!env.DISCORD_MEMBER_ROLE_ID) throw new Error("DISCORD_MEMBER_ROLE_ID obrigatória com o bot ligado");
    if (!env.DISCORD_STAFF_CHANNEL_ID) throw new Error("DISCORD_STAFF_CHANNEL_ID obrigatória com o bot ligado");
    if (!env.DISCORD_EVENTS_CHANNEL_ID) throw new Error("DISCORD_EVENTS_CHANNEL_ID obrigatória com o bot ligado");
    if (!env.DISCORD_WAITING_VOICE_CHANNEL_ID) throw new Error("DISCORD_WAITING_VOICE_CHANNEL_ID obrigatória com o bot ligado");
    if (!env.DISCORD_EVENT_CATEGORY_ID) throw new Error("DISCORD_EVENT_CATEGORY_ID obrigatória com o bot ligado");
    return {
      module: BotModule,
      // Global só por causa do MEMBER_IMPORTER: o controller de admin (AuthModule) usa o mesmo serviço do comando.
      global: true,
      imports: [
        // GuildVoiceStates: join/leave/move em voz (TASK-018). GuildMembers (boas-vindas, TASK-120) só se a
        // permissão Server Members Intent estiver ligada no portal: senão o login falha. Decidido no boot.
        NecordModule.forRootAsync({
          useFactory: async () => ({
            token: env.DISCORD_TOKEN,
            intents: await resolveGatewayIntents({
              token: env.DISCORD_TOKEN,
              readFlags: options.readApplicationFlags ?? readApplicationFlags,
              logger: new Logger("BotModule"),
            }),
            // Single guild (Q4): comandos registrados só na GUILD_ID, nunca globais.
            development: [env.GUILD_ID],
          }),
        }),
      ],
      providers: [
        PingCommand,
        ReadyListener,
        VoiceListener,
        VoiceTrackingService,
        VoiceHeartbeatService,
        VoiceBootListener,
        { provide: VOICE_HEARTBEAT_INTERVAL_MS, useValue: DEFAULT_HEARTBEAT_INTERVAL_MS },
        { provide: VOICE_CLOCK, useValue: () => new Date() },
        { provide: VOICE_GUILD_ID, useValue: env.GUILD_ID },
        // TASK-014: apelido + cargo Membro na aprovação de nick.
        { provide: DISCORD_GUILD_ID, useValue: env.GUILD_ID },
        { provide: DISCORD_GUILD_GATEWAY, useClass: DiscordJsGuildGateway },
        { provide: DISCORD_MEMBER_ROLE_ID, useValue: env.DISCORD_MEMBER_ROLE_ID },
        DiscordNickSync,
        // TASK-118: a correção de grafia (módulo de membros) aplica o apelido pelo mesmo caminho e fila da aprovação.
        { provide: NICK_CORRECTION_SYNC, useExisting: DiscordNickSync },
        DiscordMemberSync,
        // TASK-106: nova tentativa de apelido e cargo recusados (a rota da staff recebe este serviço, travado no teste de fiação).
        NickSyncRetryService,
        { provide: NICK_SYNC_RETRIER, useExisting: NickSyncRetryService },
        // TASK-015: embed do pedido de nick com botões no canal da staff.
        { provide: DISCORD_STAFF_CHANNEL_ID, useValue: env.DISCORD_STAFF_CHANNEL_ID },
        { provide: STAFF_CHANNEL_GATEWAY, useClass: DiscordJsStaffChannelGateway },
        NickStaffEmbedService,
        NickEmbedInteractions,
        // TASK-035: /registrar nick pelo Discord (mesmo serviço do painel).
        ReferralCommand,
        RegisterNickCommand,
        // TASK-107: /saldo, só leitura do próprio saldo (mesmas leituras da carteira do painel).
        SaldoCommand,
        { provide: SALDO_PUBLIC_URL, useValue: env.PUBLIC_URL ?? null },
        // TASK-120: boas-vindas no privado com botão de registrar (NJ5/NJ6). O evento só chega com GuildMembers ligado.
        { provide: WELCOME_GATEWAY, useClass: DiscordJsWelcomeGateway },
        { provide: WELCOME_PUBLIC_URL, useValue: env.PUBLIC_URL ?? null },
        WelcomeListener,
        WelcomeInteractions,
        // TASK-109: avisos no privado de saque e pedido da loja. O envio é daqui; a fila e a regra são do serviço de avisos.
        { provide: MEMBER_DM_GATEWAY, useClass: DiscordJsMemberDmGateway },
        // TASK-109: aviso de saque parado no canal da staff (mesmo DISCORD_STAFF_CHANNEL_ID da fila de nick).
        { provide: STALE_WITHDRAWAL_GATEWAY, useClass: DiscordJsStaleWithdrawalGateway },
        // TASK-042: import dos membros já regularizados no Discord (leitura da guild por REST + /importar-membros).
        { provide: DISCORD_GUILD_MEMBERS_GATEWAY, useClass: DiscordJsGuildMembersGateway },
        DiscordMemberImportService,
        { provide: MEMBER_IMPORTER, useExisting: DiscordMemberImportService },
        ImportMembersCommand,
        // TASK-022: embed de inscrição do evento com botão por role e lista de espera.
        { provide: DISCORD_EVENTS_CHANNEL_ID, useValue: env.DISCORD_EVENTS_CHANNEL_ID },
        { provide: EVENTS_CHANNEL_GATEWAY, useClass: DiscordJsEventsChannelGateway },
        EventEmbedService,
        EventSignupInteractions,
        // TASK-024: canal de voz por evento (start cria e arrasta; finish devolve e apaga) + /evento iniciar|encerrar.
        { provide: DISCORD_WAITING_VOICE_CHANNEL_ID, useValue: env.DISCORD_WAITING_VOICE_CHANNEL_ID },
        { provide: DISCORD_EVENT_CATEGORY_ID, useValue: env.DISCORD_EVENT_CATEGORY_ID },
        { provide: EVENT_VOICE_GATEWAY, useClass: DiscordJsEventVoiceGateway },
        EventVoiceService,
        EventCommand,
        // TASK-085: menu de gestão da call no chat de texto do canal de voz (PE9 a PE11).
        // TASK-111: a call fechada acompanha a lista de inscritos (PE10, ME1). Fila por canal e prazo por chamada.
        { provide: EVENT_CALL_TIMING, useValue: DEFAULT_EVENT_CALL_TIMING },
        EventCallLockService,
        // TASK-111: banir ou desbanir passa pelo gancho e reaplica a liberação de quem está numa call fechada.
        { provide: MEMBER_ACCESS_HOOK, useExisting: EventCallLockService },
        EventCallInteractions,
        // TASK-087: chamar no privado quem confirmou e não entrou na call (PE12 a PE16).
        { provide: SUMMON_CLOCK, useValue: () => new Date() },
        EventSummonService,
        { provide: EVENT_SUMMONER, useExisting: EventSummonService },
        // TASK-086: pergunta no chat da call sobre quem entrou sem estar inscrito (PE7/PE8).
        { provide: LATE_SIGNUP_BATCH_MS, useValue: DEFAULT_LATE_SIGNUP_BATCH_MS },
        EventLateSignupService,
        EventLateSignupInteractions,
        // TASK-056: emoji da Buffunfa resolvido no boot (env > descoberto > texto puro, F6-28).
        { provide: BUFFUNFA_EMOJI_GATEWAY, useClass: DiscordJsGuildEmojiGateway },
        { provide: BUFFUNFA_EMOJI_ID, useValue: env.DISCORD_BUFFUNFA_EMOJI_ID ?? null },
        { provide: BUFFUNFA_EMOJI_FILE, useValue: env.BUFFUNFA_EMOJI_FILE },
        BuffunfaEmojiService,
        // TASK-114.03: mural da blacklist no canal do Discord. Sem canal configurado, o serviço fica `off` e não assina nada.
        { provide: DISCORD_BLACKLIST_CHANNEL_ID, useValue: env.DISCORD_BLACKLIST_CHANNEL_ID ?? null },
        { provide: MURAL_CHANNEL_GATEWAY, useClass: DiscordJsBlacklistMuralGateway },
        { provide: BLACKLIST_MURAL_CLOCK, useValue: () => new Date() },
        { provide: BLACKLIST_MURAL_INTERVAL_MS, useValue: DEFAULT_BLACKLIST_MURAL_INTERVAL_MS },
        BlacklistMuralService,
        { provide: BLACKLIST_MURAL, useExisting: BlacklistMuralService },
        BlacklistMuralBootListener,
        // TASK-114.04: aviso à staff quando alguém da blacklist entra, registra nick ou se inscreve (BL5). Mesmo canal da fila de nick.
        { provide: BLACKLIST_ALERT_GATEWAY, useClass: DiscordJsBlacklistAlertGateway },
        { provide: BLACKLIST_ALERT_CLOCK, useValue: () => new Date() },
        { provide: BLACKLIST_ALERT_PUBLIC_URL, useValue: env.PUBLIC_URL ?? null },
        BlacklistAlertService,
        BlacklistJoinListener,
        // TASK-114.04: /blacklist no Discord (BL8). Chama o BlacklistService do painel; o autocomplete de "tirar" confere o cargo a cada uso.
        BlacklistCommand,
        BlacklistEntryAutocomplete,
      ],
      // DISCORD_GUILD_MEMBERS_GATEWAY sai daqui para a limpeza diária (TASK-049) ler a guild com o mesmo cliente.
      // EVENT_SUMMONER sai daqui para o endpoint do painel (TASK-087) chamar o mesmo serviço do menu da call.
      // DISCORD_GUILD_GATEWAY sai daqui para o banimento (TASK-113) tirar cargos. Antes ele não era exportado:
      // o AuthModule recebia null em silêncio e o cargo Membro nunca saía em produção.
      // MEMBER_DM_GATEWAY e STALE_WITHDRAWAL_GATEWAY saem daqui para os serviços de avisos (TASK-109), fora da pasta bot.
      exports: [DiscordMemberImportService, MEMBER_IMPORTER, DISCORD_GUILD_MEMBERS_GATEWAY, DISCORD_GUILD_GATEWAY, NICK_SYNC_RETRIER, NICK_CORRECTION_SYNC, BuffunfaEmojiService, EVENT_SUMMONER, MEMBER_ACCESS_HOOK, BLACKLIST_MURAL, MEMBER_DM_GATEWAY, STALE_WITHDRAWAL_GATEWAY],
    };
  }
}
