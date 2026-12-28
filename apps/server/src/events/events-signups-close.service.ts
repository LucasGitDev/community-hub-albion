import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Routine } from "../scheduling/routine.js";
import { EventsService } from "./events.service.js";

export const EVENTS_CLOCK = Symbol("EVENTS_CLOCK");
export const SIGNUPS_CLOSE_INTERVAL_MS = Symbol("SIGNUPS_CLOSE_INTERVAL_MS");
/** 30s: granularidade boa o bastante para um horário marcado e barata (índice parcial só nos `open`). */
export const DEFAULT_SIGNUPS_CLOSE_INTERVAL_MS = 30_000;
export const EVENT_SIGNUPS_CLOSE_ROUTINE = "events-signups-close";

export type Clock = () => Date;

/**
 * Fecha a inscrição dos eventos cujo `signups_close_at` venceu (AC#5). Não conhece Discord: quem quiser
 * reagir assina `EventsService.onEventTransition`. Idempotente (o próprio filtro por estado garante) e
 * sem empilhar passadas: se o banco estiver lento, a próxima é pulada.
 */
@Injectable()
export class EventSignupsCloseService implements OnApplicationShutdown {
  private readonly logger = new Logger("EventSignupsClose");
  private readonly routine: Routine;

  constructor(
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(EVENTS_CLOCK) private readonly clock: Clock,
    @Inject(SIGNUPS_CLOSE_INTERVAL_MS) private readonly intervalMs: number,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(EVENT_SIGNUPS_CLOSE_ROUTINE, registry, this.logger);
  }

  /** Idempotente: chamar de novo não cria segundo timer. */
  start(): void {
    this.routine.start(this.intervalMs, () => this.closeDueNow());
  }

  stop(): void {
    this.routine.stop();
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** Uma passada. Nunca lança: erro de banco vai para o log e a próxima passada tenta de novo. Devolve 0 quando pulou ou falhou. */
  async sweep(): Promise<number> {
    return (await this.routine.run(() => this.closeDueNow())) ?? 0;
  }

  private async closeDueNow(): Promise<number> {
    const closed = await this.events.closeDue(this.clock());
    if (closed.length > 0) this.logger.log(`Inscrições fechadas no horário: ${closed.map((e) => e.name).join(", ")}`);
    return closed.length;
  }
}
