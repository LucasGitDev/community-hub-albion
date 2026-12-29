import { Inject, Injectable, Optional } from "@nestjs/common";
import { officialNick, type AlbionLookupResult } from "@albion-hub/shared";
import type { AlbionPlayerLookup } from "../domain/albion-lookup.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";

/** Prazo total da consulta que decide a grafia gravada no registro e na aprovação (TASK-118, item 2). */
export const NICK_LOOKUP_DEADLINE_MS = 3_000;

/** Espera do prazo. Injetável: o teste passa um relógio falso e não espera 3 s de verdade. */
export type NickLookupWait = (ms: number) => Promise<void>;
export const NICK_LOOKUP_WAIT = Symbol("NICK_LOOKUP_WAIT");

export const waitForReal: NickLookupWait = (ms) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

const DEADLINE_PASSED = Symbol("deadline-passed");

/**
 * Consulta da grafia oficial com prazo (TASK-118). A consulta é ajuda, nunca bloqueio (NJ2): passou dos 3 s, falhou
 * ou não achou, quem chama grava o digitado. Nunca lança. Usa o mesmo cache do `AlbionPlayerLookup` (TASK-016).
 */
@Injectable()
export class OfficialNickService {
  constructor(
    @Inject(ALBION_PLAYER_LOOKUP) private readonly albion: AlbionPlayerLookup,
    @Optional() @Inject(NICK_LOOKUP_WAIT) private readonly wait: NickLookupWait = waitForReal,
  ) {}

  /** Resultado da consulta dentro do prazo; null = passou do prazo, falhou ou lançou. */
  async lookupWithin(nick: string): Promise<AlbionLookupResult | null> {
    const deadline = this.wait(NICK_LOOKUP_DEADLINE_MS).then((): typeof DEADLINE_PASSED => DEADLINE_PASSED);
    try {
      const answer = await Promise.race([this.albion.lookup(nick), deadline]);
      return answer === DEADLINE_PASSED ? null : answer;
    } catch {
      return null;
    }
  }

  /** Nick a gravar: a grafia do jogo quando a consulta confirma o mesmo nick; senão o digitado (NJ1, NJ2). */
  async resolve(typed: string): Promise<string> {
    const result = await this.lookupWithin(typed);
    return result ? officialNick(typed, result) : typed;
  }
}
