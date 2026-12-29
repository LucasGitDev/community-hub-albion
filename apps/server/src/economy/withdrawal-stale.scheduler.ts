import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Routine } from "../scheduling/routine.js";
import { WithdrawalStaleAlertService } from "./withdrawal-stale.service.js";

export const STALE_WITHDRAWAL_ROUTINE = "withdrawal-stale-alert";
export const STALE_WITHDRAWAL_INTERVAL_MS = 15 * 60 * 1000;
/** Primeira passada logo depois do boot: no deploy, os saques antigos saem no primeiro aviso. */
export const STALE_WITHDRAWAL_BOOT_DELAY_MS = 60 * 1000;
export const STALE_WITHDRAWAL_TIMING = Symbol("STALE_WITHDRAWAL_TIMING");

export interface StaleWithdrawalTiming {
  intervalMs: number;
  bootDelayMs: number;
}

/** Agenda a passada do saque parado pela `Routine` (decisão 6): a cada 15 min, e uma vez logo após o boot. */
@Injectable()
export class WithdrawalStaleScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("WithdrawalStale");
  private readonly routine: Routine;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    @Inject(WithdrawalStaleAlertService) private readonly service: WithdrawalStaleAlertService,
    @Inject(STALE_WITHDRAWAL_TIMING) private readonly timing: StaleWithdrawalTiming,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(STALE_WITHDRAWAL_ROUTINE, registry, this.logger);
  }

  onApplicationBootstrap(): void {
    this.start();
  }

  /** Idempotente: chamar de novo não cria segundo timer. */
  start(): void {
    this.routine.start(this.timing.intervalMs, () => this.service.pass());
    if (this.bootTimer === null) {
      this.bootTimer = setTimeout(() => {
        this.bootTimer = null;
        void this.routine.run(() => this.service.pass());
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

  /** Uma passada agora (testes e operação). Não sobrepõe a que já roda. */
  tick(): Promise<number | undefined> {
    return this.routine.run(() => this.service.pass());
  }
}
