import { Inject, Injectable, Logger } from "@nestjs/common";
import { getMemberNoticeRecipient, type DbHandle } from "@albion-hub/db";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError, DISCORD_CALL_TIMEOUT } from "../domain/discord-errors.js";
import type { EmbedView } from "../domain/embed-view.js";
import { buildMemberNoticeView, type MemberNotice, type MemberNotifier } from "../domain/member-notice.js";
import { NoticeQueue } from "./notice-queue.js";

export const MEMBER_DM_GATEWAY = Symbol("MEMBER_DM_GATEWAY");
export const MEMBER_NOTICE_PUBLIC_URL = Symbol("MEMBER_NOTICE_PUBLIC_URL");
export const MEMBER_NOTICE_OPTIONS = Symbol("MEMBER_NOTICE_OPTIONS");

/** Porta de envio no privado. O bot implementa; os testes usam fake. Erro do Discord sobe para o serviço logar. */
export interface MemberDmGateway {
  sendDirect(discordId: string, view: EmbedView): Promise<void>;
}

export interface MemberNoticeOptions {
  /** Prazo de uma chamada ao Discord. Passou disso, conta como erro passageiro. */
  timeoutMs: number;
  /** Novas tentativas depois da primeira, só para erro passageiro (DM bloqueada nunca tenta de novo). */
  retries: number;
  /** Espera entre tentativas. */
  retryDelayMs: number;
}

export const DEFAULT_MEMBER_NOTICE_OPTIONS: MemberNoticeOptions = { timeoutMs: 10_000, retries: 2, retryDelayMs: 2_000 };

/** Códigos do Discord para "a pessoa não recebe DM" (privado fechado ou usuário inexistente): não adianta insistir. */
const PERMANENT_DM_CODES = new Set<unknown>([50007, 10013, "DIRECT_MESSAGE_UNAVAILABLE"]);

/**
 * Avisos no privado ao dono do saque ou do pedido (TASK-109). `notify` só empilha e volta: quem chama (o
 * serviço de saque ou da loja, depois do commit) nunca espera o Discord nem o banco.
 *
 * Na hora de enviar, a fila lê o destinatário: sem conta, banido, fora da guilda ou com o aviso desligado,
 * não envia. A preferência é a da hora do envio, não a de quando o aviso foi criado.
 *
 * Falha nunca sobe: DM bloqueada não tenta de novo; erro passageiro (timeout, Discord fora do ar) tenta mais
 * `retries` vezes; o que sobrar vira linha de log. Não publica na timeline: a decisão que gerou o aviso já publica.
 */
@Injectable()
export class MemberNotifierService implements MemberNotifier {
  private readonly logger = new Logger("MemberNotifier");
  private readonly queue: NoticeQueue<MemberNotice>;

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(MEMBER_DM_GATEWAY) private readonly gateway: MemberDmGateway,
    @Inject(MEMBER_NOTICE_PUBLIC_URL) private readonly publicUrl: string | null,
    @Inject(MEMBER_NOTICE_OPTIONS) private readonly options: MemberNoticeOptions = DEFAULT_MEMBER_NOTICE_OPTIONS,
  ) {
    this.queue = new NoticeQueue((notice) => this.deliver(notice));
  }

  notify(notice: MemberNotice): void {
    try {
      this.queue.push(notice);
    } catch (error) {
      this.logger.warn(`Aviso no privado não entrou na fila (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** Espera a fila esvaziar. Só testes usam: em produção o envio é sempre em segundo plano. */
  idle(): Promise<void> {
    return this.queue.idle();
  }

  private async deliver(notice: MemberNotice): Promise<void> {
    try {
      const recipient = await getMemberNoticeRecipient(this.handle.db, notice.userId);
      if (!recipient || recipient.bannedAt || recipient.leftGuildAt || !recipient.dmNoticesEnabled) return;
      const view = buildMemberNoticeView(notice, this.publicUrl);
      await this.sendWithRetry(notice, recipient.discordId, view);
    } catch (error) {
      this.logger.warn(`Aviso no privado (${notice.kind}) não enviado: ${describeDiscordError(error)}`);
    }
  }

  private async sendWithRetry(notice: MemberNotice, discordId: string, view: EmbedView): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await withDeadline(this.gateway.sendDirect(discordId, view), this.options.timeoutMs);
        return;
      } catch (error) {
        if (isPermanent(error) || attempt >= this.options.retries) {
          this.logger.warn(`Aviso no privado (${notice.kind}) não enviado: ${describeDiscordError(error)}`);
          return;
        }
        await delay(this.options.retryDelayMs);
      }
    }
  }
}

function isPermanent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && PERMANENT_DM_CODES.has((error as { code: unknown }).code);
}

/** Prazo por chamada: o envio não pode prender a fila. O timer é `unref` para não segurar o processo. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`Discord não respondeu em ${ms} ms`), { code: DISCORD_CALL_TIMEOUT })), ms);
    timer.unref?.();
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
