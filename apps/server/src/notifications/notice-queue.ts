/**
 * Fila em memória e em série (TASK-109, decisão 3): um item por vez, na ordem em que chegou. `push` nunca
 * espera: quem empilha segue, e o consumo roda em segundo plano. O `handle` nunca deve lançar; se lançar, a
 * fila segue com o próximo item (o erro não pode parar os avisos seguintes).
 *
 * Reiniciar o processo perde o que está na fila, como a timeline (T11). Aviso que não saiu some: é aceito,
 * porque o aviso é um extra e o estado do saque ou do pedido continua correto no banco.
 */
export class NoticeQueue<T> {
  private readonly items: T[] = [];
  private draining: Promise<void> | null = null;

  constructor(private readonly handle: (item: T) => Promise<void>) {}

  push(item: T): void {
    this.items.push(item);
    if (!this.draining) this.draining = this.drain();
  }

  /** Espera a fila esvaziar, inclusive itens empilhados durante a espera. Só testes usam. */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  get size(): number {
    return this.items.length;
  }

  private async drain(): Promise<void> {
    try {
      while (this.items.length > 0) {
        const item = this.items.shift()!;
        try {
          await this.handle(item);
        } catch {
          // O `handle` não lança por contrato; se lançar mesmo assim, o próximo item segue.
        }
      }
    } finally {
      this.draining = null;
    }
  }
}
