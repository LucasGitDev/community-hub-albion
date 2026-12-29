import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { listActiveEntriesForMural, type DbHandle } from "@albion-hub/db";
import type { BlacklistMuralStatusView } from "@albion-hub/shared";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { type BlacklistMuralSource } from "../blacklist/blacklist-mural.token.js";
import { DB_HANDLE } from "../db/db.module.js";
import { Routine } from "../scheduling/routine.js";
import { DISCORD_BLACKLIST_CHANNEL_ID, MURAL_CHANNEL_GATEWAY, type MuralChannelGateway } from "./blacklist-mural.gateway.js";
import type { ChannelPort } from "./channel-port.js";
import { MuralPassError, REASON_DB, REASON_WRITE, reconcileMural, toMuralDesired } from "./blacklist-mural.reconcile.js";

export const BLACKLIST_MURAL_CLOCK = Symbol("BLACKLIST_MURAL_CLOCK");
export const BLACKLIST_MURAL_INTERVAL_MS = Symbol("BLACKLIST_MURAL_INTERVAL_MS");
/** Dez minutos: corrige mensagem apagada à mão e queda do Discord que não gerou evento. */
export const DEFAULT_BLACKLIST_MURAL_INTERVAL_MS = 10 * 60_000;
export const BLACKLIST_MURAL_ROUTINE = "blacklist-mural";

const NO_CHANNEL_REASON = "Escolha o canal do mural em Configurações.";

/**
 * Mural da blacklist no canal do Discord (TASK-114.03, BL6). O canal é a fonte do que está publicado: cada passada
 * reconcilia o banco com o canal (ver `reconcileMural`). Roda quando o bot fica pronto, depois de cada mudança da
 * blacklist e a cada dez minutos.
 *
 * Concorrência: uma passada por vez. Pedido que chega durante uma passada vira UMA passada extra depois dela; vários
 * pedidos no meio viram só essa. O ouvinte de `onChange` só agenda e volta na hora: ele é aguardado dentro do fluxo
 * de banir, então nunca espera o Discord nem lança.
 *
 * Sem canal configurado o serviço não assina nada, não liga o timer e responde `off`.
 */
@Injectable()
export class BlacklistMuralService implements BlacklistMuralSource, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("BlacklistMural");
  private readonly routine: Routine;
  private ready = false;
  /** Última passada: `ok` com a contagem, ou erro com a frase. `null` até a primeira passada. */
  private last: { at: Date; ok: true; count: number } | { at: Date; ok: false; reason: string } | null = null;
  private lastOkAt: Date | null = null;
  private current: Promise<void> | null = null;
  private again = false;
  private unsubscribe: (() => void) | null = null;

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(BlacklistService) private readonly blacklist: BlacklistService,
    @Inject(MURAL_CHANNEL_GATEWAY) private readonly gateway: MuralChannelGateway,
    @Inject(DISCORD_BLACKLIST_CHANNEL_ID) private readonly channelPort: ChannelPort,
    @Inject(BLACKLIST_MURAL_CLOCK) private readonly clock: () => Date,
    @Inject(BLACKLIST_MURAL_INTERVAL_MS) private readonly intervalMs: number,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(BLACKLIST_MURAL_ROUTINE, registry, this.logger);
  }

  onModuleInit(): void {
    // Só agenda: o pedido vira passada em background e o ouvinte volta antes de qualquer chamada ao Discord.
    this.unsubscribe = this.blacklist.onChange(() => {
      void this.request();
    });
  }

  /** Chamado quando o bot fica pronto: liga o timer e roda a primeira passada. Idempotente. */
  botReady(): void {
    if (this.ready) return;
    this.ready = true;
    this.routine.start(this.intervalMs, () => this.request());
    void this.request();
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.routine.stop();
  }

  /**
   * Pede uma passada. Se já há uma rodando, marca mais uma para depois dela (um só pedido extra, não um por pedido).
   * Antes do bot ficar pronto, não faz nada: a primeira passada do `botReady` cobre o que mudou até lá.
   * Nunca lança: a promessa devolvida só serve para quem quer esperar (testes).
   */
  request(): Promise<void> {
    if (!this.ready || !this.channelPort()) return Promise.resolve();
    if (this.current) {
      this.again = true;
      return this.current;
    }
    this.current = (async () => {
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again);
      } finally {
        // Sem `await` entre o último teste de `again` e este `finally`: um pedido não cai numa janela entre os dois.
        this.current = null;
      }
    })();
    return this.current;
  }

  /** Quando a passada em andamento (se houver) termina. Para testes e para quem precisa esperar. */
  settled(): Promise<void> {
    return this.current ?? Promise.resolve();
  }

  status(): BlacklistMuralStatusView {
    if (!this.channelPort()) return { state: "off", reason: NO_CHANNEL_REASON };
    if (!this.last) return { state: "pending" };
    if (this.last.ok) return { state: "ok", syncedAt: this.last.at.toISOString(), count: this.last.count };
    return {
      state: "error",
      reason: this.last.reason,
      lastAttemptAt: this.last.at.toISOString(),
      lastOkAt: this.lastOkAt ? this.lastOkAt.toISOString() : null,
    };
  }

  /** Uma passada. Nunca lança: o resultado vai para `status()` e para o log. */
  private async pass(): Promise<void> {
    // Sem canal escolhido o mural fica desligado: nada a reconciliar, nada a registrar (TASK-122, configuração viva).
    if (!this.channelPort()) return;
    const at = this.clock();
    try {
      const entries = await listActiveEntriesForMural(this.handle.db);
      const outcome = await reconcileMural(this.gateway, entries.map(toMuralDesired));
      if (outcome.failed > 0) {
        this.recordFailure(at, REASON_WRITE);
        return;
      }
      this.last = { at, ok: true, count: entries.length };
      this.lastOkAt = at;
      if (outcome.writes > 0) this.logger.log(`Mural sincronizado: ${entries.length} pessoas, ${outcome.writes} mensagens alteradas.`);
    } catch (error) {
      if (error instanceof MuralPassError) {
        this.recordFailure(at, error.reason);
      } else {
        this.logger.error(`Mural: falha inesperada na passada (${error instanceof Error ? error.message : String(error)}).`);
        this.recordFailure(at, REASON_DB);
      }
    }
  }

  private recordFailure(at: Date, reason: string): void {
    this.last = { at, ok: false, reason };
    this.logger.warn(`Mural: ${reason}`);
  }
}
