import { Global, Module } from "@nestjs/common";
import { BLACKLIST_MURAL, OffBlacklistMural } from "./blacklist-mural.token.js";
import { BlacklistService } from "./blacklist.service.js";

/** Trava a fiação do mural (TASK-114.03): o `BlacklistService` é UM só, compartilhado pela API e pelo mural. */
export const MURAL_OFF_REASON_NO_BOT = "O bot do Discord está desligado, então o mural não roda.";

/**
 * Serviço da blacklist fora do AuthModule, global: o mural (BotModule) assina as mudanças do MESMO serviço que a API
 * usa. Antes ele morava no AuthModule sem export, e um segundo provider criaria outra instância com outro ouvinte.
 */
@Global()
@Module({
  providers: [BlacklistService],
  exports: [BlacklistService],
})
export class BlacklistModule {}

/** Sem bot, o token do mural vira a implementação `off`: a rota e a tela continuam funcionando e dizem o motivo. */
@Global()
@Module({
  providers: [{ provide: BLACKLIST_MURAL, useValue: new OffBlacklistMural(MURAL_OFF_REASON_NO_BOT) }],
  exports: [BLACKLIST_MURAL],
})
export class BlacklistMuralOffModule {}
