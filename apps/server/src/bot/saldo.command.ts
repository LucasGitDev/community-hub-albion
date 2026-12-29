import { Inject, Injectable, Logger } from "@nestjs/common";
import type { DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { Context, SlashCommand } from "necord";
import { BOT_BANNED_REPLY, loadBotActor } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { buildSaldoEmbed, SALDO_COMMAND, SALDO_ENTRY_LIMIT, SALDO_REPLIES, type SaldoEmbed } from "../domain/saldo-command.js";
import { isConfiguredGuild } from "../domain/register-nick.js";
import { LedgerService } from "../economy/ledger.service.js";
import { WithdrawalService } from "../economy/withdrawal.service.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";

/** Link do painel do `/saldo` (PUBLIC_URL), null quando a env não existe. */
export const SALDO_PUBLIC_URL = Symbol("SALDO_PUBLIC_URL");

/** Subconjunto de ChatInputCommandInteraction usado aqui (os testes simulam). */
export interface SaldoCommandInteraction {
  guildId: string | null;
  user: { id: string };
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content?: string; embeds?: SaldoEmbed[]; allowedMentions: { parse: [] } }): Promise<unknown>;
}

/**
 * `/saldo` (TASK-107): o membro vê o próprio saldo sem abrir o painel. Sem opções, e sem caminho para ver o saldo
 * de outra pessoa, nem para staff. É só leitura: não publica na timeline.
 *
 * Os números vêm das mesmas leituras da carteira do painel (`GET /api/me/withdrawals` e `GET /api/me/ledger`):
 * a reserva de saque pelo `WithdrawalService.balance`, os dois saldos pelo `LedgerService.balances` e o extrato
 * pelo `LedgerService.statement`. Nenhuma conta nova aqui.
 */
@Injectable()
export class SaldoCommand {
  private readonly logger = new Logger("SaldoCommand");

  constructor(
    private readonly withdrawals: WithdrawalService,
    private readonly ledger: LedgerService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
    // Link do painel na resposta (opcional: sem PUBLIC_URL a resposta só não o cita).
    @Inject(SALDO_PUBLIC_URL) private readonly publicUrl: string | null,
  ) {}

  @SlashCommand({ name: SALDO_COMMAND.name, description: SALDO_COMMAND.description })
  async onSaldo(@Context() [interaction]: [SaldoCommandInteraction]): Promise<void> {
    if (!isConfiguredGuild(interaction.guildId, this.guildId)) {
      await this.respond(interaction, SALDO_REPLIES.wrongGuild, false);
      return;
    }
    let deferred = false;
    try {
      // Antes de qualquer ida ao banco: a consulta pode passar dos 3 s da interação.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      const actor = await loadBotActor(this.handle.db, { discordId: interaction.user.id });
      if (actor.status === "banned") {
        await interaction.editReply({ content: BOT_BANNED_REPLY, allowedMentions: { parse: [] } });
        return;
      }
      if (actor.status === "unregistered") {
        await interaction.editReply({ content: SALDO_REPLIES.unregistered, allowedMentions: { parse: [] } });
        return;
      }
      const [silver, balances, page] = await Promise.all([
        this.withdrawals.balance(actor.userId),
        this.ledger.balances(actor.userId),
        this.ledger.statement(actor.userId, "all", { limit: SALDO_ENTRY_LIMIT }),
      ]);
      const embed = buildSaldoEmbed({
        silver: { available: silver.available, reserved: silver.reserved },
        buffunfa: balances.buffunfa,
        entries: page.entries.map((e) => ({ amount: e.amount, currency: e.currency, kind: e.kind, referenceType: e.referenceType, referenceId: e.referenceId, createdAt: e.createdAt })),
        publicUrl: this.publicUrl,
      });
      await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      this.logger.error(`/saldo de ${interaction.user.id} falhou: ${String(error)}`);
      await this.respond(interaction, SALDO_REPLIES.failed, deferred);
    }
  }

  private async respond(interaction: SaldoCommandInteraction, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content, allowedMentions: { parse: [] } });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (error) {
      this.logger.error(`Não consegui responder o /saldo: ${String(error)}`);
    }
  }
}
