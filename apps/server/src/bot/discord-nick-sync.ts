import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { getBanStatus, getNickStatus, type DbHandle } from "@albion-hub/db";
import type { NickSyncAction, NickSyncReason } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { configMissingError, describeDiscordError } from "../domain/discord-errors.js";
import { nickSyncReasonOf } from "../domain/nick-sync.js";
import { DEFAULT_DISCORD_CALL_TIMEOUT_MS, DISCORD_CALL_TIMEOUT_MS, withDeadline } from "../members/ban-role-removal.service.js";
import { KeyedSerialQueue } from "./keyed-serial-queue.js";
import { DISCORD_GUILD_GATEWAY, type DiscordGuildGateway } from "./discord-guild.gateway.js";
import { DISCORD_MEMBER_ROLE_ID } from "./discord-member-role.token.js";
import type { ChannelPort } from "./channel-port.js";

/** Resultado de uma ação. `applied` e `banned` e `skipped` apagam a falha; só `failed` deixa uma linha. */
export type NickSyncAttempt = { kind: "applied" } | { kind: "banned" } | { kind: "skipped" } | { kind: "failed"; reason: NickSyncReason };

/**
 * Aplicação de apelido e cargo Membro no Discord (TASK-106), compartilhada pela aprovação e pela nova tentativa.
 * Duas regras: as ações de uma mesma pessoa rodam uma de cada vez (fila por userId), então aprovação e tentativa
 * nunca se atropelam; e o apelido aplicado é sempre o vigente do banco no momento da chamada, nunca o do pedido.
 * Cada chamada ao Discord tem prazo (withDeadline). Nunca lança: falha vira `failed` com motivo.
 */
@Injectable()
export class DiscordNickSync {
  private readonly logger = new Logger("DiscordNickSync");
  private readonly queue = new KeyedSerialQueue();

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_GATEWAY) private readonly gateway: DiscordGuildGateway,
    @Inject(DISCORD_MEMBER_ROLE_ID) private readonly memberRolePort: ChannelPort,
    @Optional() @Inject(DISCORD_CALL_TIMEOUT_MS) private readonly callTimeoutMs: number = DEFAULT_DISCORD_CALL_TIMEOUT_MS,
  ) {}

  /** Roda `job` depois de qualquer outro trabalho de nick da mesma pessoa. */
  exclusive<T>(userId: string, job: () => Promise<T>): Promise<T> {
    return this.queue.run(userId, job);
  }

  /** Tenta uma ação. `auditReason` é o motivo que o Discord grava no registro de auditoria. */
  async attempt(input: { userId: string; discordId: string; action: NickSyncAction; auditReason: string }): Promise<NickSyncAttempt> {
    if (input.action === "nickname") return this.nickname(input.userId, input.discordId, input.auditReason);
    return this.memberRole(input.userId, input.discordId, input.auditReason);
  }

  private async nickname(userId: string, discordId: string, reason: string): Promise<NickSyncAttempt> {
    const nick = (await getNickStatus(this.handle.db, userId)).gameNick;
    if (!nick) return { kind: "skipped" };
    try {
      await withDeadline(this.gateway.setNickname(discordId, nick, reason), this.callTimeoutMs);
      return { kind: "applied" };
    } catch (error) {
      this.logger.warn(`Apelido de ${discordId} não aplicado: ${describeDiscordError(error)}`);
      return { kind: "failed", reason: nickSyncReasonOf(error) };
    }
  }

  /**
   * Cargo Membro nunca vai para banido (TASK-113, item 7). Confere antes e depois de dar o cargo: um banimento que
   * entrou no meio desfaz a entrega, porque a passada de cargos do banimento pode ter rodado antes dela.
   */
  private async memberRole(userId: string, discordId: string, reason: string): Promise<NickSyncAttempt> {
    if (await this.isBanned(userId)) return { kind: "banned" };
    const memberRoleId = this.memberRolePort();
    if (!memberRoleId) {
      this.logger.warn(`Cargo Membro de ${discordId} não dado: ${configMissingError("O cargo Membro").message}`);
      return { kind: "failed", reason: "other" };
    }
    try {
      await withDeadline(this.gateway.addRole(discordId, memberRoleId, reason), this.callTimeoutMs);
    } catch (error) {
      this.logger.warn(`Cargo Membro de ${discordId} não dado: ${describeDiscordError(error)}`);
      return { kind: "failed", reason: nickSyncReasonOf(error) };
    }
    if (await this.isBanned(userId)) {
      try {
        await withDeadline(this.gateway.removeRole(discordId, memberRoleId, "Banido: cargo Membro desfeito na sincronização"), this.callTimeoutMs);
      } catch (error) {
        this.logger.warn(`Cargo Membro de ${discordId} não desfeito após banimento: ${describeDiscordError(error)}`);
      }
      return { kind: "banned" };
    }
    return { kind: "applied" };
  }

  private async isBanned(userId: string): Promise<boolean> {
    return (await getBanStatus(this.handle.db, userId)) !== null;
  }
}
