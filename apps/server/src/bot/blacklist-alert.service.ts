import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
  findAlertPersonByDiscordId,
  findAlertPersonByUserId,
  findBlacklistMatches,
  releaseBlacklistAlert,
  reserveBlacklistAlert,
  type BlacklistAlertKind,
  type BlacklistHit,
  type DbHandle,
} from "@albion-hub/db";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import { buildBlacklistAlertView, type BlacklistAlertHit, type BlacklistAlertTrigger } from "../domain/blacklist-alert.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { BLACKLIST_ALERT_GATEWAY, type BlacklistAlertGateway } from "./blacklist-alert.gateway.js";

export const BLACKLIST_ALERT_CLOCK = Symbol("BLACKLIST_ALERT_CLOCK");
export const BLACKLIST_ALERT_PUBLIC_URL = Symbol("BLACKLIST_ALERT_PUBLIC_URL");

/** Quem é avaliado: o que o Discord informou mais o que a conta guarda. */
interface Person {
  discordId: string;
  discordHandle: string | null;
  names: readonly (string | null | undefined)[];
  playerId: string | null;
}

/**
 * Aviso à staff quando alguém da blacklist entra no servidor, registra nick ou se inscreve em evento (TASK-114.04, BL5).
 *
 * Regras: a coincidência é a de `findBlacklistMatches` (BL4); no máximo um aviso por pessoa e tipo em 24 h, com a reserva
 * atômica do banco (sobrevive a reinício); quem não tem conta também avisa na entrada. Nunca bloqueia nem atrasa: quem
 * chama dispara sem esperar, e cada método só resolve (nunca rejeita). Falha vira linha de log. Se o Discord recusar o
 * envio, a reserva é liberada para a próxima tentativa. A pessoa nunca fica sabendo: nada volta para ela.
 */
@Injectable()
export class BlacklistAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("BlacklistAlert");
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(BLACKLIST_ALERT_GATEWAY) private readonly gateway: BlacklistAlertGateway,
    @Inject(BLACKLIST_ALERT_CLOCK) private readonly clock: () => Date,
    @Inject(BLACKLIST_ALERT_PUBLIC_URL) private readonly publicUrl: string | null,
    @Inject(NickRegistrationService) private readonly registrations: NickRegistrationService,
    @Inject(EventSignupsService) private readonly signups: EventSignupsService,
  ) {}

  onModuleInit(): void {
    this.unsubscribe.push(
      this.registrations.onRegistered((event) => {
        void this.alertNick(event.userId, event.nick);
      }),
      this.signups.onSignupChanged((event) => {
        if (event.change === "join") void this.alertSignup(event.signup.userId);
      }),
    );
  }

  onModuleDestroy(): void {
    for (const off of this.unsubscribe.splice(0)) off();
  }

  /** Entrada no servidor. Vale para quem não recebe as boas-vindas (já tem nick, por exemplo). */
  async alertJoin(member: { discordId: string; username: string; displayName: string }): Promise<void> {
    await this.guarded("join", async () => {
      const account = await findAlertPersonByDiscordId(this.handle.db, member.discordId);
      return this.check("join", {
        discordId: member.discordId,
        discordHandle: member.username,
        names: [member.displayName, account?.gameNick],
        playerId: account?.albionPlayerId ?? null,
      });
    });
  }

  /** Registro de nick: o nick pedido e o vigente, pela conta. */
  async alertNick(userId: string, nick: string): Promise<void> {
    await this.guarded("nick", async () => {
      const account = await findAlertPersonByUserId(this.handle.db, userId);
      if (!account) return;
      return this.check("nick", { discordId: account.discordId, discordHandle: account.discordUsername, names: [nick, account.gameNick], playerId: account.albionPlayerId });
    });
  }

  /** Inscrição em evento: pela conta de quem se inscreveu. */
  async alertSignup(userId: string): Promise<void> {
    await this.guarded("signup", async () => {
      const account = await findAlertPersonByUserId(this.handle.db, userId);
      if (!account) return;
      return this.check("signup", { discordId: account.discordId, discordHandle: account.discordUsername, names: [account.gameNick], playerId: account.albionPlayerId });
    });
  }

  /** Erro em qualquer ponto vira linha de log: quem chamou já seguiu a vida. */
  private async guarded(trigger: BlacklistAlertTrigger, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`Aviso da blacklist (${trigger}) falhou: ${describeDiscordError(error)}`);
    }
  }

  private async check(trigger: BlacklistAlertKind, person: Person): Promise<void> {
    const hits = await findBlacklistMatches(this.handle.db, {
      discordId: person.discordId,
      discordHandle: person.discordHandle,
      names: person.names,
      playerId: person.playerId,
    });
    if (hits.length === 0) return;
    const reservedAt = await reserveBlacklistAlert(this.handle.db, { discordId: person.discordId, kind: trigger, now: this.clock() });
    if (!reservedAt) return;
    try {
      await this.gateway.post(buildBlacklistAlertView({ trigger, discordId: person.discordId, hits: hits.map(toAlertHit), panelUrl: this.publicUrl }));
    } catch (error) {
      this.logger.warn(`Aviso da blacklist (${trigger}) não enviado: ${describeDiscordError(error)}`);
      await releaseBlacklistAlert(this.handle.db, { discordId: person.discordId, kind: trigger, reservedAt });
    }
  }
}

/** Só o que o aviso mostra. A nota interna da entrada não passa daqui, nem por acidente. */
function toAlertHit(hit: BlacklistHit): BlacklistAlertHit {
  return { entryName: hit.entry.displayName, publicText: hit.entry.publicText, identifier: { kind: hit.identifier.kind, value: hit.identifier.value } };
}
