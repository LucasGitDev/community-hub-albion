import { MURAL_PAGE_SIZE, type MuralChannelGateway, type MuralMessage, type MuralPost } from "./blacklist-mural.gateway.js";

/**
 * Canal falso do mural para teste (TASK-114.03), no padrão de `FakeTimelinePublisher`. Guarda as mensagens como o
 * Discord as devolveria (ids crescentes, leitura da mais nova para a mais antiga, páginas de 100) e registra cada
 * escrita. Falhas são programadas por operação e por ordem de chamada.
 */

export const FAKE_BOT_ID = "900000000000000001";
export const FAKE_OTHER_AUTHOR_ID = "900000000000000002";

export type MuralOp = "readPage" | "post" | "edit" | "remove";

export interface FakeMuralMessage extends MuralMessage {
  post: MuralPost | null;
}

interface PlannedFailure {
  op: MuralOp;
  nth: number;
  error: Error;
  /** Só para `post`: a mensagem chega a ser gravada e a resposta se perde (queda entre publicar e terminar). */
  persist: boolean;
}

/** Erro com o código que o Discord usa. */
export function discordError(code: number | string, message = `discord ${code}`): Error {
  return Object.assign(new Error(message), { code });
}

export class FakeBlacklistMuralGateway implements MuralChannelGateway {
  /** Mensagens do canal, da mais antiga para a mais nova. */
  readonly messages: FakeMuralMessage[] = [];
  /** Escritas que chegaram ao canal, na ordem (o que o teste afirma: nada além do esperado). */
  readonly writes: { op: "post" | "edit" | "remove"; messageId: string }[] = [];
  readonly calls: Record<MuralOp, number> = { readPage: 0, post: 0, edit: 0, remove: 0 };
  botId: string | null = FAKE_BOT_ID;
  /** Quando definido, a leitura espera esta promessa (simula uma passada demorada). */
  hold: Promise<void> | null = null;
  private seq = 1_000_000_000_000_000_000n;
  private readonly planned: PlannedFailure[] = [];
  private readonly always = new Map<MuralOp, Error>();

  /** Falha a `nth` chamada (1 = a primeira) da operação. Com `persist`, o post grava antes de falhar. */
  failOn(op: MuralOp, nth: number, error: Error, persist = false): void {
    this.planned.push({ op, nth, error, persist });
  }

  /** Falha toda chamada da operação até `recover`. */
  failAlways(op: MuralOp, error: Error): void {
    this.always.set(op, error);
  }

  recover(): void {
    this.always.clear();
    this.planned.length = 0;
  }

  /** Mensagem do próprio bot, como se já estivesse no canal (de outra execução, por exemplo). */
  seedBot(post: MuralPost, id?: string): string {
    return this.add(this.botId ?? FAKE_BOT_ID, post.footer, post, id);
  }

  /** Mensagem de outro autor com o rodapé de marca: não é do bot, então nunca pode ser tocada. */
  seedForeign(footer: string | null, id?: string): string {
    return this.add(FAKE_OTHER_AUTHOR_ID, footer, null, id);
  }

  /** Mensagem do bot sem marca (outro aviso qualquer): também não é do mural. */
  seedBotUnmarked(text: string, id?: string): string {
    return this.add(this.botId ?? FAKE_BOT_ID, text, null, id);
  }

  /** Mensagens do mural (do bot, com marca) hoje no canal. */
  ownMessages(): FakeMuralMessage[] {
    return this.messages.filter((m) => m.authorId === this.botId && m.post !== null);
  }

  botUserId(): string | null {
    return this.botId;
  }

  async readPage(before: string | null): Promise<MuralMessage[]> {
    this.calls.readPage++;
    if (this.hold) await this.hold;
    this.maybeFail("readPage", this.calls.readPage);
    const newestFirst = [...this.messages].reverse();
    const start = before === null ? 0 : newestFirst.findIndex((m) => m.id === before) + 1;
    return newestFirst.slice(start, start + MURAL_PAGE_SIZE).map(({ id, authorId, footer }) => ({ id, authorId, footer }));
  }

  async post(message: MuralPost): Promise<string> {
    this.calls.post++;
    const planned = this.maybeFail("post", this.calls.post, true);
    const id = this.add(this.botId ?? FAKE_BOT_ID, message.footer, message);
    this.writes.push({ op: "post", messageId: id });
    if (planned) throw planned.error;
    return id;
  }

  async edit(messageId: string, message: MuralPost): Promise<void> {
    this.calls.edit++;
    this.maybeFail("edit", this.calls.edit);
    const found = this.messages.find((m) => m.id === messageId);
    // Mensagem que sumiu: o Discord responde Unknown Message (10008).
    if (!found) throw discordError(10008, "Unknown Message");
    found.footer = message.footer;
    found.post = message;
    this.writes.push({ op: "edit", messageId });
  }

  async remove(messageId: string): Promise<void> {
    this.calls.remove++;
    this.maybeFail("remove", this.calls.remove);
    const index = this.messages.findIndex((m) => m.id === messageId);
    if (index < 0) throw discordError(10008, "Unknown Message");
    this.messages.splice(index, 1);
    this.writes.push({ op: "remove", messageId });
  }

  /** Apaga à mão, como um admin faria pelo Discord (sem passar pelo bot). */
  deleteByHand(messageId: string): void {
    const index = this.messages.findIndex((m) => m.id === messageId);
    if (index >= 0) this.messages.splice(index, 1);
  }

  private add(authorId: string, footer: string | null, post: MuralPost | null, id?: string): string {
    const messageId = id ?? (++this.seq).toString();
    this.messages.push({ id: messageId, authorId, footer, post });
    this.messages.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
    return messageId;
  }

  /**
   * Lança a falha programada, se for a vez dela. Para o post com `persist`, devolve a falha para o chamador lançar
   * depois de gravar (a mensagem já está no canal quando a resposta se perde).
   */
  private maybeFail(op: MuralOp, nth: number, deferPersist = false): PlannedFailure | undefined {
    const always = this.always.get(op);
    if (always) throw always;
    const index = this.planned.findIndex((p) => p.op === op && p.nth === nth);
    if (index < 0) return undefined;
    const [planned] = this.planned.splice(index, 1);
    if (planned!.persist && deferPersist) return planned;
    throw planned!.error;
  }
}
