import { type DynamicModule, Module, type Provider } from "@nestjs/common";
import type { MemberNotifier } from "../domain/member-notice.js";
import { MEMBER_NOTIFIER } from "../domain/member-notice.js";
import { DEFAULT_MEMBER_NOTICE_OPTIONS, MEMBER_NOTICE_OPTIONS, MEMBER_NOTICE_PUBLIC_URL, MemberNotifierService } from "./member-notifier.service.js";

export interface MemberNotifierModuleOptions {
  /** Com bot, o envio é o Discord (MemberNotifierService). Sem bot, é no-op: a operação segue sem aviso. */
  bot: boolean;
  /** `PUBLIC_URL` do painel, para o link dos avisos. */
  publicUrl: string | null;
  /** Dublê para testes de integração: substitui o envio. */
  notifier?: MemberNotifier;
}

/** No-op sem bot: aceita tudo e não faz nada, como a timeline desligada (T6). */
export class NoopMemberNotifier implements MemberNotifier {
  notify(): void {}
}

/**
 * `MEMBER_NOTIFIER` global e sempre presente (TASK-109). Os serviços de saque e da loja injetam sem saber se o
 * bot está ligado, igual à timeline: com bot, o Discord; sem bot ou com dublê, o que foi escolhido.
 */
@Module({})
export class MemberNotifierModule {
  static register(options: MemberNotifierModuleOptions): DynamicModule {
    return { module: MemberNotifierModule, global: true, providers: notifierProviders(options), exports: [MEMBER_NOTIFIER] };
  }
}

function notifierProviders(options: MemberNotifierModuleOptions): Provider[] {
  if (options.notifier) return [{ provide: MEMBER_NOTIFIER, useValue: options.notifier }];
  if (!options.bot) return [{ provide: MEMBER_NOTIFIER, useValue: new NoopMemberNotifier() }];
  return [
    MemberNotifierService,
    { provide: MEMBER_NOTICE_PUBLIC_URL, useValue: options.publicUrl },
    { provide: MEMBER_NOTICE_OPTIONS, useValue: DEFAULT_MEMBER_NOTICE_OPTIONS },
    { provide: MEMBER_NOTIFIER, useExisting: MemberNotifierService },
  ];
}
