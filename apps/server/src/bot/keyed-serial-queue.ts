/** Código do erro quando uma chamada ao Discord passa do prazo dado por quem chama (TASK-111). */
export const DISCORD_CALL_TIMEOUT = "DISCORD_CALL_TIMEOUT";

/**
 * Corre a chamada contra um prazo. Quem perde a corrida recebe `DISCORD_CALL_TIMEOUT`; a promessa original
 * segue viva e, se resolver depois, o valor é descartado. O `catch` vazio impede rejeição sem dono.
 */
export function withDeadline<T>(call: Promise<T>, ms: number): Promise<T> {
  call.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`Discord não respondeu em ${ms} ms`), { code: DISCORD_CALL_TIMEOUT })), ms);
  });
  return Promise.race([call, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Fila serial **por chave** dentro do processo (TASK-111, item 5). Jobs da mesma chave rodam um de cada vez,
 * na ordem de chegada; chaves diferentes não esperam umas pelas outras. Um job que falha não trava o próximo,
 * e quando a fila da chave esvazia a entrada sai do mapa (nada cresce para sempre).
 */
export class KeyedSerialQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(job);
    // A cauda nunca rejeita: o erro é de quem enfileirou (via `result`), não de quem vem depois.
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Quantas chaves têm trabalho pendente agora (para teste e diagnóstico). */
  get pendingKeys(): number {
    return this.tails.size;
  }
}
