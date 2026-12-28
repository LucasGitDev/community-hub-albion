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
