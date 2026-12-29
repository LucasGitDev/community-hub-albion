import { Inject, Injectable, Logger } from "@nestjs/common";
import { claimStaleWithdrawals, listTimelineUsers, releaseStaleWithdrawalAlerts, type DbHandle } from "@albion-hub/db";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import { buildStaleWithdrawalView, STALE_WITHDRAWAL_AFTER_MS } from "../domain/stale-withdrawal.js";
import { STALE_WITHDRAWAL_GATEWAY, type StaleWithdrawalGateway } from "../bot/stale-withdrawal.gateway.js";

export const STALE_WITHDRAWAL_CLOCK = Symbol("STALE_WITHDRAWAL_CLOCK");
export const STALE_WITHDRAWAL_PUBLIC_URL = Symbol("STALE_WITHDRAWAL_PUBLIC_URL");

/**
 * Passada do saque parado (TASK-109, decisão 6): saques `pending` com mais de 24 h e sem aviso geram **um** embed
 * no canal da staff. A marca `stale_alert_at` é gravada antes do envio, de forma atômica (quem ganha a linha avisa;
 * reinício e duas instâncias não repetem). Se o Discord recusar, a marca é desfeita e a próxima passada tenta de novo.
 *
 * Não muda o saque nem o saldo: é só aviso. Não publica na timeline (a decisão de saque é que publica).
 * Nunca lança: quem chama é a `Routine`, que também não deixa passadas se sobreporem.
 */
@Injectable()
export class WithdrawalStaleAlertService {
  private readonly logger = new Logger("WithdrawalStale");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(STALE_WITHDRAWAL_GATEWAY) private readonly gateway: StaleWithdrawalGateway,
    @Inject(STALE_WITHDRAWAL_CLOCK) private readonly clock: () => Date,
    @Inject(STALE_WITHDRAWAL_PUBLIC_URL) private readonly publicUrl: string | null,
  ) {}

  /** Uma passada. Devolve quantos saques entraram no aviso desta passada (0 quando não havia nenhum). */
  async pass(): Promise<number> {
    const now = this.clock();
    const claimed = await claimStaleWithdrawals(this.handle.db, { olderThan: new Date(now.getTime() - STALE_WITHDRAWAL_AFTER_MS), now });
    if (claimed.length === 0) return 0;
    try {
      const people = await listTimelineUsers(
        this.handle.db,
        claimed.map((w) => w.userId),
      );
      const lines = claimed.map((w) => ({ nick: people.get(w.userId)?.name ?? "Membro", amount: w.amount, createdAt: w.createdAt }));
      await this.gateway.post(buildStaleWithdrawalView(lines, now, this.publicUrl));
      return claimed.length;
    } catch (error) {
      await releaseStaleWithdrawalAlerts(
        this.handle.db,
        claimed.map((w) => w.id),
      ).catch((releaseError: unknown) => this.logger.error(`Saque parado: não consegui desfazer a marca (${describeDiscordError(releaseError)})`));
      this.logger.warn(`Aviso de saque parado não enviado, a próxima passada tenta de novo: ${describeDiscordError(error)}`);
      return 0;
    }
  }
}
