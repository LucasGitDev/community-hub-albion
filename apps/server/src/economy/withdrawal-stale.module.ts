import { type DynamicModule, Module } from "@nestjs/common";
import { STALE_WITHDRAWAL_CLOCK, STALE_WITHDRAWAL_PUBLIC_URL, WithdrawalStaleAlertService } from "./withdrawal-stale.service.js";
import { STALE_WITHDRAWAL_INTERVAL_MS, STALE_WITHDRAWAL_BOOT_DELAY_MS, STALE_WITHDRAWAL_TIMING, WithdrawalStaleScheduler } from "./withdrawal-stale.scheduler.js";

/**
 * Saque parado (TASK-109). Só entra com o bot ligado: o aviso vai ao canal da staff pelo Discord. Sem bot a
 * aplicação sobe normal e nenhuma passada roda.
 */
@Module({})
export class WithdrawalStaleModule {
  static register(options: { publicUrl: string | null; clock?: () => Date }): DynamicModule {
    return {
      module: WithdrawalStaleModule,
      providers: [
        WithdrawalStaleAlertService,
        WithdrawalStaleScheduler,
        { provide: STALE_WITHDRAWAL_CLOCK, useValue: options.clock ?? (() => new Date()) },
        { provide: STALE_WITHDRAWAL_PUBLIC_URL, useValue: options.publicUrl },
        { provide: STALE_WITHDRAWAL_TIMING, useValue: { intervalMs: STALE_WITHDRAWAL_INTERVAL_MS, bootDelayMs: STALE_WITHDRAWAL_BOOT_DELAY_MS } },
      ],
      exports: [WithdrawalStaleScheduler],
    };
  }
}
