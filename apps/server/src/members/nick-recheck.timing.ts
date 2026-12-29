import { waitForReal } from "./official-nick.service.js";

/** Horário da passada diária: 5h de Brasília, uma hora depois da limpeza das 4h (TASK-049). */
export const NICK_RECHECK_HOUR = 5;
/** Indisponíveis seguidas que param a passada do dia (disjuntor): a API está fora, não adianta insistir. */
export const NICK_RECHECK_UNAVAILABLE_LIMIT = 5;
export const NICK_RECHECK_ROUTINE = "nick-recheck";

/** Relógio, pausa e agendamento injetáveis: o teste passa tempo falso e não espera de verdade. */
export interface NickRecheckTiming {
  clock: () => Date;
  /** Espera entre duas consultas da mesma passada. */
  sleep: (ms: number) => Promise<void>;
  pauseMs: number;
  /** Quanto depois do boot a primeira passada roda (uma vez, para corrigir os nicks atuais logo). */
  bootDelayMs: number;
  /** Passo do relógio que pergunta "já passou das 5h?". */
  tickMs: number;
}

export const NICK_RECHECK_TIMING = Symbol("NICK_RECHECK_TIMING");

export const DEFAULT_NICK_RECHECK_TIMING: NickRecheckTiming = {
  clock: () => new Date(),
  sleep: waitForReal,
  pauseMs: 1_500,
  bootDelayMs: 3 * 60_000,
  tickMs: 5 * 60_000,
};
