import type { Logger } from "@nestjs/common";
import type { SchedulerRegistry } from "@nestjs/schedule";

/**
 * Uma rotina periódica do servidor, registrada pelo nome no `SchedulerRegistry` do `@nestjs/schedule`.
 *
 * O registro é dinâmico, feito pelo `start()` de cada serviço, e não por `@Cron`/`@Interval`: a rotina de
 * presença só pode começar depois da reconciliação do bot, e testes e e2e não podem disparar rotinas sozinhos.
 *
 * Regras que valem para toda rotina, num lugar só:
 * - idempotente: `start` duas vezes é um timer só (um nome no registro);
 * - sem sobreposição: passada que ainda roda faz a seguinte ser pulada, pelo timer ou por chamada direta;
 * - erro vai para o log e não impede a passada seguinte; nunca lança;
 * - `unref`: o timer não segura o processo vivo sozinho;
 * - `stop` tira do registro. No encerramento o próprio agendador já limpa, e o serviço chama `stop` também.
 */
export class Routine {
  private inFlight = false;

  constructor(
    readonly name: string,
    private readonly registry: SchedulerRegistry,
    private readonly logger: Logger,
  ) {}

  get running(): boolean {
    return this.registry.doesExist("interval", this.name);
  }

  /** Liga o intervalo. Cada disparo do timer passa por `run`, então também não sobrepõe. */
  start(intervalMs: number, pass: () => Promise<unknown>): void {
    if (this.running) return;
    const timer = setInterval(() => void this.run(pass), intervalMs);
    timer.unref?.();
    this.registry.addInterval(this.name, timer);
  }

  stop(): void {
    if (this.running) this.registry.deleteInterval(this.name);
  }

  /**
   * Uma passada. Devolve o resultado; devolve `undefined` quando pulou (a anterior ainda roda) ou quando
   * falhou (o erro já foi para o log). Nunca lança.
   */
  async run<T>(pass: () => Promise<T>): Promise<T | undefined> {
    if (this.inFlight) return undefined;
    // Marcado antes de chamar `pass`: uma chamada reentrante na mesma passada também é pulada.
    this.inFlight = true;
    try {
      return await pass();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`${this.name}: passada falhou (${reason}). A próxima passada roda no intervalo seguinte.`, error instanceof Error ? error.stack : undefined);
      return undefined;
    } finally {
      this.inFlight = false;
    }
  }
}
