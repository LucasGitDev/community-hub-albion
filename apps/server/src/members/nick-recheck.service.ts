import { Inject, Injectable } from "@nestjs/common";
import { listGameNicksToCheck, type DbHandle } from "@albion-hub/db";
import type { AlbionLookupResult } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import type { AlbionPlayerLookup } from "../domain/albion-lookup.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { NICK_RECHECK_TIMING, NICK_RECHECK_UNAVAILABLE_LIMIT, type NickRecheckTiming } from "./nick-recheck.timing.js";

export type NickRecheckSummary =
  | { skipped: "disabled" }
  | { skipped: null; checked: number; corrected: number; unavailable: number; stopped: boolean };

/**
 * Passada diária de conferência da grafia (TASK-118, item 6): percorre quem tem nick e está na guild, um por vez,
 * com pausa entre consultas. Cada consulta que acha o jogador passa pela correção (a mesma da edição e do recheck).
 *
 * - API desligada: a primeira resposta confirma e a passada termina sem mais consultas;
 * - falha de uma consulta não para a passada: conta como indisponível e segue;
 * - cinco indisponíveis seguidas param a passada (disjuntor): a sexta não é consultada, e a do dia seguinte tenta de novo.
 *
 * Não roda sozinha: quem decide quando é o `NickRecheckScheduler`.
 */
@Injectable()
export class NickRecheckService {
  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(ALBION_PLAYER_LOOKUP) private readonly albion: AlbionPlayerLookup,
    @Inject(NickCorrectionService) private readonly corrections: NickCorrectionService,
    @Inject(NICK_RECHECK_TIMING) private readonly timing: NickRecheckTiming,
  ) {}

  async runPass(): Promise<NickRecheckSummary> {
    const people = await listGameNicksToCheck(this.handle.db);
    let checked = 0;
    let corrected = 0;
    let unavailable = 0;
    let streak = 0;
    for (const [index, person] of people.entries()) {
      if (index > 0) await this.timing.sleep(this.timing.pauseMs);
      const result = await this.consult(person.gameNick);
      if (result?.status === "disabled") return { skipped: "disabled" };
      if (!result || result.status === "unavailable") {
        unavailable++;
        streak++;
        if (streak >= NICK_RECHECK_UNAVAILABLE_LIMIT) return { skipped: null, checked, corrected, unavailable, stopped: true };
        continue;
      }
      streak = 0;
      checked++;
      const fix = await this.corrections.correct(person.userId, result, null);
      if (fix.changed) corrected++;
    }
    return { skipped: null, checked, corrected, unavailable, stopped: false };
  }

  /** null = a consulta lançou: conta como indisponível, nunca para a passada. */
  private async consult(nick: string): Promise<AlbionLookupResult | null> {
    try {
      return await this.albion.lookup(nick);
    } catch {
      return null;
    }
  }
}
