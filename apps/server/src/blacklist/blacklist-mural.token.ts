import type { BlacklistMuralStatusView } from "@albion-hub/shared";

/**
 * Porta de leitura da situação do mural da blacklist (TASK-114.03). A rota da staff e a tela leem só isto.
 * A implementação real mora no BotModule (`BlacklistMuralService`); sem bot, entra `OffBlacklistMural`, para a
 * tela dizer o motivo em vez de falhar. Quem fornece o token sempre é um dos dois: ver `blacklist.module.ts`.
 */
export const BLACKLIST_MURAL = Symbol("BLACKLIST_MURAL");

export interface BlacklistMuralSource {
  status(): BlacklistMuralStatusView;
}

/** Mural desligado com motivo fixo (bot do Discord desligado). Nunca lança e nunca toca o Discord. */
export class OffBlacklistMural implements BlacklistMuralSource {
  constructor(private readonly reason: string) {}

  status(): BlacklistMuralStatusView {
    return { state: "off", reason: this.reason };
  }
}
