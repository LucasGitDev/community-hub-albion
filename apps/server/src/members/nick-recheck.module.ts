import { type DynamicModule, Module, type OnApplicationBootstrap } from "@nestjs/common";
import { NickRecheckScheduler } from "./nick-recheck.scheduler.js";
import { NickRecheckService } from "./nick-recheck.service.js";
import { DEFAULT_NICK_RECHECK_TIMING, NICK_RECHECK_TIMING } from "./nick-recheck.timing.js";

/**
 * Passada diária de conferência da grafia (TASK-118, item 6). Só entra na aplicação com o bot ligado, como a limpeza:
 * sem bot não há o que ligar, e os testes de API não disparam a passada sozinhos.
 */
@Module({})
export class NickRecheckModule implements OnApplicationBootstrap {
  constructor(private readonly scheduler: NickRecheckScheduler) {}

  static register(): DynamicModule {
    return {
      module: NickRecheckModule,
      providers: [NickRecheckService, NickRecheckScheduler, { provide: NICK_RECHECK_TIMING, useValue: DEFAULT_NICK_RECHECK_TIMING }],
      exports: [NickRecheckScheduler],
    };
  }

  /** Liga o agendamento quando a aplicação sobe. */
  onApplicationBootstrap(): void {
    this.scheduler.start();
  }
}
