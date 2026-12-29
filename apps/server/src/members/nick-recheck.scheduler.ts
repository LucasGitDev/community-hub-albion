import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { nextGuildCleanupRun } from "@albion-hub/shared";
import { Routine } from "../scheduling/routine.js";
import { NickRecheckService } from "./nick-recheck.service.js";
import { NICK_RECHECK_HOUR, NICK_RECHECK_ROUTINE, NICK_RECHECK_TIMING, type NickRecheckTiming } from "./nick-recheck.timing.js";

export { NICK_RECHECK_ROUTINE, NICK_RECHECK_TIMING, type NickRecheckTiming } from "./nick-recheck.timing.js";

/**
 * Agendamento da passada de conferência (TASK-118, item 6), no mesmo padrão da limpeza diária (TASK-049): um tique curto
 * compara o relógio com o próximo horário das 5h de Brasília, e uma passada única roda alguns minutos depois do boot.
 * Todas as passadas passam pela `Routine`: nunca duas ao mesmo tempo, e falha vai para o log.
 */
@Injectable()
export class NickRecheckScheduler implements OnApplicationShutdown {
  private readonly logger = new Logger("NickRecheckScheduler");
  private readonly routine: Routine;
  private nextRunAt: Date | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    @Inject(NickRecheckService) private readonly recheck: NickRecheckService,
    @Inject(NICK_RECHECK_TIMING) private readonly timing: NickRecheckTiming,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(NICK_RECHECK_ROUTINE, registry, this.logger);
  }

  /** Idempotente: chamar de novo não cria segundo timer nem antecipa a passada. */
  start(): void {
    if (this.routine.running) return;
    this.nextRunAt ??= nextGuildCleanupRun(this.timing.clock(), NICK_RECHECK_HOUR);
    this.logger.log(`Conferência do nick no Albion agendada para ${this.nextRunAt.toISOString()} (${NICK_RECHECK_HOUR}h, horário de Brasília).`);
    this.routine.start(this.timing.tickMs, () => this.due());
    if (this.bootTimer === null) {
      this.bootTimer = setTimeout(() => {
        this.bootTimer = null;
        void this.routine.run(() => this.recheck.runPass());
      }, this.timing.bootDelayMs);
      this.bootTimer.unref?.();
    }
  }

  stop(): void {
    this.routine.stop();
    if (this.bootTimer !== null) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** Um tique. Nunca lança e nunca sobrepõe a passada que já roda. */
  async tick(): Promise<void> {
    await this.routine.run(() => this.due());
  }

  /** Roda a passada se o horário chegou; marca o próximo horário antes, então uma passada que falha não repete no dia. */
  private async due(): Promise<void> {
    const now = this.timing.clock();
    if (!this.nextRunAt || now.getTime() < this.nextRunAt.getTime()) return;
    this.nextRunAt = nextGuildCleanupRun(now, NICK_RECHECK_HOUR);
    await this.recheck.runPass();
  }
}
