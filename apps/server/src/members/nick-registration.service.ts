import { Inject, Injectable, Logger } from "@nestjs/common";
import { findUserIdByDiscordId, getNickStatus, getReferrerOf, loadAccess, type DbHandle, type DiscordProfile, type NickRequest, type NickStatus } from "@albion-hub/db";
import { officialNick, sameNick, validateNick, type ReferralDeclarationOutcome } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import type { RegisterNickOutcome } from "../domain/register-nick.js";
import { AccountService } from "./account.service.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { OfficialNickService } from "./official-nick.service.js";
import { ListenerSet, type Listener } from "./listener-set.js";
import { NickRequestService } from "./nick-request.service.js";
import { ReferralService, type ReferrerInput, type ReferrerPerson } from "./referral.service.js";

/** Pedido de nick gravado pelo registro (painel, `/registrar` ou modal). Emitido depois do commit. */
export interface NickRegisteredEvent {
  userId: string;
  /** Nick que entrou no pedido (já com a grafia da consulta, quando achou). */
  nick: string;
}

export type NickRegistrationResult =
  | Exclude<RegisterNickOutcome, { kind: "requested" }>
  | { kind: "requested"; created: boolean; request: NickRequest; status: NickStatus };

/**
 * Registro vindo do Discord: o resultado mais o id da conta, quando existe. Recusa por indicação não cria
 * conta, então `userId` pode ser null mesmo com o resultado sendo uma recusa de indicação (TASK-123).
 */
export interface DiscordRegistration {
  result: NickRegistrationResult;
  /** null só quando o nick era inválido: nesse caso nenhuma conta foi criada. */
  userId: string | null;
}

/** Recusa antes de qualquer escrita: tudo que não é o pedido gravado. */
type Refusal = Exclude<RegisterNickOutcome, { kind: "requested" }>;

/** Traduz a recusa da conferência de indicador para o resultado do registro. */
function toRefusal(outcome: ReferralDeclarationOutcome): Refusal {
  switch (outcome.kind) {
    case "invalid":
      return { kind: "invalid", error: outcome.error };
    case "self":
      return { kind: "referrer_self" };
    default:
      return { kind: "referrer_invalid", name: outcome.kind === "referrer_invalid" ? outcome.name : null };
  }
}

/** Converte para o resultado plano usado nas respostas do comando. */
export function toRegisterOutcome(result: NickRegistrationResult): RegisterNickOutcome {
  if (result.kind !== "requested") return result;
  return { kind: "requested", created: result.created, nick: result.request.nick, gameNick: result.status.gameNick };
}

/**
 * Registro/troca de nick do membro (TASK-012 + TASK-035). Único caminho para painel (POST /api/me/nick) e slash
 * command `/registrar`: valida (Q14), recusa o nick vigente, cria/corrige a pendência via NickRequestService (hook do
 * embed da staff) e pré-aquece a consulta Albion sem esperar. Nunca mexe no nick vigente nem nos papéis (Q31).
 */
@Injectable()
export class NickRegistrationService {
  private readonly logger = new Logger(NickRegistrationService.name);
  private readonly listeners = new ListenerSet<NickRegisteredEvent>(this.logger, "Listener de registro de nick");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(OfficialNickService) private readonly official: OfficialNickService,
    @Inject(NickRequestService) private readonly requests: NickRequestService,
    @Inject(AccountService) private readonly accounts: AccountService,
    @Inject(NickCorrectionService) private readonly corrections: NickCorrectionService,
    @Inject(ReferralService) private readonly referrals: ReferralService,
  ) {}

  /** Registra um ouvinte do pedido gravado (aviso da blacklist, TASK-114.04). Retorna a função que o remove. */
  onRegistered(listener: Listener<NickRegisteredEvent>): () => void {
    return this.listeners.add(listener);
  }

  /**
   * Quem precisa dizer quem indicou (TASK-123, AC#1 e AC#5): sem nick aprovado, sem indicação gravada e sem
   * papel de admin. Membro aprovado que troca de nick e quem já declarou não são perguntados de novo.
   */
  async referralRequiredFor(userId: string): Promise<boolean> {
    const db = this.handle.db;
    const status = await getNickStatus(db, userId);
    if (status.gameNick) return false;
    if (await getReferrerOf(db, userId)) return false;
    return !(await loadAccess(db, userId)).roles.includes("admin");
  }

  /**
   * Registro/troca pelo painel. Ordem: valida o nick, vê se precisa de indicação, confere o indicador, e só
   * então grava a indicação e o pedido. Recusa não deixa rastro (AC#3): nada é gravado antes da conferência.
   */
  async register(userId: string, input: unknown, referrer: ReferrerInput | null = null): Promise<NickRegistrationResult> {
    const parsed = validateNick(input);
    if (!parsed.ok) return { kind: "invalid", error: parsed.error };
    const vetted = await this.vetReferral(userId, await this.referralRequiredFor(userId), referrer);
    if (vetted.refusal) return vetted.refusal;
    if (vetted.referrer) await this.referrals.recordReferral(userId, vetted.referrer);
    return this.registerValid(userId, parsed.nick);
  }

  /**
   * Comando do bot e formulário do privado: identidade vem da interação na guild configurada (o chamador
   * confere a guild). Quem não tem conta ainda só ganha uma depois de a indicação ser conferida: recusa não
   * cria conta. Admin de BOOTSTRAP_ADMIN_DISCORD_IDS nunca precisa de indicação.
   */
  async registerFromDiscord(profile: DiscordProfile, input: unknown, referrer: ReferrerInput | null = null): Promise<DiscordRegistration> {
    const parsed = validateNick(input);
    // Nick inválido nem cria conta: não há usuário para devolver, e nada foi gravado.
    if (!parsed.ok) return { result: { kind: "invalid", error: parsed.error }, userId: null };
    const existingId = await findUserIdByDiscordId(this.handle.db, profile.discordId);
    const needed = !this.accounts.isBootstrapAdmin(profile.discordId) && (existingId ? await this.referralRequiredFor(existingId) : true);
    const vetted = await this.vetReferral(existingId, needed, referrer);
    if (vetted.refusal) return { result: vetted.refusal, userId: existingId };
    const { user } = await this.accounts.ensureFromDiscord(profile);
    if (vetted.referrer) await this.referrals.recordReferral(user.id, vetted.referrer);
    return { result: await this.registerValid(user.id, parsed.nick), userId: user.id };
  }

  /** Confere a indicação antes de qualquer escrita. Sem exigência, não olha o indicador (quem já declarou não é perguntado). */
  private async vetReferral(
    userId: string | null,
    needed: boolean,
    referrer: ReferrerInput | null,
  ): Promise<{ refusal: Refusal; referrer?: undefined } | { refusal: null; referrer: ReferrerPerson | null }> {
    if (!needed) return { refusal: null, referrer: null };
    if (!referrer) return { refusal: { kind: "referral_required" } };
    const found = await this.referrals.findReferrer(userId, referrer);
    if (!found.ok) return { refusal: toRefusal(found.outcome) };
    return { refusal: null, referrer: found.referrer };
  }

  private async registerValid(userId: string, nick: string): Promise<NickRegistrationResult> {
    // Consulta com prazo de 3 s antes de gravar (TASK-118): achou, grava a grafia do jogo; senão, o digitado.
    const result = await this.official.lookupWithin(nick);
    const status = await getNickStatus(this.handle.db, userId);
    if (status.gameNick && sameNick(status.gameNick, nick)) {
      // Mesma pessoa, outra grafia: corrige pela consulta (TASK-118, item 5) e responde com o nome do jogo.
      const fixed = await this.corrections.correct(userId, result, userId);
      return { kind: "same_nick", gameNick: fixed.gameNick ?? status.gameNick };
    }
    const { request, created } = await this.requests.request(userId, result ? officialNick(nick, result) : nick);
    await this.listeners.emit({ userId, nick: request.nick }, `registro ${userId}`);
    return { kind: "requested", created, request, status };
  }
}
