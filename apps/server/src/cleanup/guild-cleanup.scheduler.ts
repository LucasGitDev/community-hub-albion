import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { GUILD_CLEANUP_HOUR, nextGuildCleanupRun } from "@albion-hub/shared";
import { Routine } from "../scheduling/routine.js";
import { GUILD_CLEANUP_CLOCK, GuildCleanupService, type Clock } from "./guild-cleanup.service.js";

export const GUILD_CLEANUP_TICK_MS = Symbol("GUILD_CLEANUP_TICK_MS");
/** Passo curto do relógio. A limpeza é diária; o tique só pergunta "já passou das 4h?". */
export const DEFAULT_GUILD_CLEANUP_TICK_MS = 5 * 60_000;
export const GUILD_CLEANUP_ROUTINE = "guild-cleanup";

/**
 * Agendamento da limpeza diária (TASK-049, AC#1), no mesmo processo do bot e da API — sem cron externo
 * nem dependência nova além do agendador do Nest, que só guarda o registro das rotinas.
 *
 * Um intervalo curto comparando o relógio com o próximo horário, e não um `setTimeout` de 24h: o
 * processo pode ser reiniciado, suspenso ou ter o relógio ajustado, e um timer longo perderia a
 * madrugada em silêncio. Perder uma passada não é grave (a de amanhã faz o mesmo), mas *achar* que
 * rodou seria. O horário é o das 4h de Brasília, qualquer que seja o fuso do processo.
 */
@Injectable()
export class GuildCleanupScheduler implements OnApplicationShutdown {
  private readonly logger = new Logger("GuildCleanupScheduler");
  private readonly routine: Routine;
  private nextRunAt: Date | null = null;

  constructor(
    @Inject(GuildCleanupService) private readonly cleanup: GuildCleanupService,
    @Inject(GUILD_CLEANUP_CLOCK) private readonly clock: Clock,
    @Inject(GUILD_CLEANUP_TICK_MS) private readonly tickMs: number,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(GUILD_CLEANUP_ROUTINE, registry, this.logger);
  }

  /** Idempotente: chamar de novo não cria segundo timer nem antecipa a passada. */
  start(): void {
    if (this.routine.running) return;
    this.nextRunAt ??= nextGuildCleanupRun(this.clock());
    this.logger.log(`Limpeza diária agendada para ${this.nextRunAt.toISOString()} (${GUILD_CLEANUP_HOUR}h, horário de Brasília).`);
    this.routine.start(this.tickMs, () => this.due());
  }

  stop(): void {
    this.routine.stop();
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** Um tique. A subida do processo **não** dispara limpeza: só o horário dispara. Nunca lança. */
  async tick(): Promise<void> {
    await this.routine.run(() => this.due());
  }

  /** Roda a passada se o horário chegou. */
  private async due(): Promise<void> {
    const now = this.clock();
    if (!this.nextRunAt || now.getTime() < this.nextRunAt.getTime()) return;
    // O próximo horário é marcado antes de rodar: uma passada lenta não vira duas seguidas, e uma que falha
    // não é repetida no mesmo dia (quem decide é a passada do dia seguinte).
    this.nextRunAt = nextGuildCleanupRun(now);
    await this.cleanup.run();
  }

  /** Só para teste e diagnóstico: quando a próxima passada está marcada. */
  get scheduledFor(): Date | null {
    return this.nextRunAt;
  }
}
