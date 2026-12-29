import { Inject, Injectable, Logger } from "@nestjs/common";
import { getNickStatus, type DbHandle, type DiscordProfile, type NickRequest, type NickStatus } from "@albion-hub/db";
import { officialNick, sameNick, validateNick } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import type { RegisterNickOutcome } from "../domain/register-nick.js";
import { AccountService } from "./account.service.js";
import { NickCorrectionService } from "./nick-correction.service.js";
import { OfficialNickService } from "./official-nick.service.js";
import { ListenerSet, type Listener } from "./listener-set.js";
import { NickRequestService } from "./nick-request.service.js";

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
 * Registro vindo do Discord: o resultado mais o id da conta garantida na interação. O id sai daqui porque
 * o `/registrar` também declara a indicação (TASK-074, AC#1), e a indicação é gravada por id de usuário —
 * sem isso o comando teria que redescobrir a conta que este serviço acabou de garantir.
 */
export interface DiscordRegistration {
  result: NickRegistrationResult;
  /** null só quando o nick era inválido: nesse caso nenhuma conta foi criada. */
  userId: string | null;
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
  ) {}

  /** Registra um ouvinte do pedido gravado (aviso da blacklist, TASK-114.04). Retorna a função que o remove. */
  onRegistered(listener: Listener<NickRegisteredEvent>): () => void {
    return this.listeners.add(listener);
  }

  async register(userId: string, input: unknown): Promise<NickRegistrationResult> {
    const parsed = validateNick(input);
    if (!parsed.ok) return { kind: "invalid", error: parsed.error };
    return this.registerValid(userId, parsed.nick);
  }

  /**
   * Comando do bot: identidade vem da interação na guild configurada (o chamador confere a guild). Valida antes de
   * criar o usuário e concede os mesmos papéis do login OAuth (`member`, `admin` só para BOOTSTRAP_ADMIN_DISCORD_IDS).
   */
  async registerFromDiscord(profile: DiscordProfile, input: unknown): Promise<DiscordRegistration> {
    const parsed = validateNick(input);
    // Nick inválido nem cria conta: não há usuário para devolver, e nada foi gravado.
    if (!parsed.ok) return { result: { kind: "invalid", error: parsed.error }, userId: null };
    const { user } = await this.accounts.ensureFromDiscord(profile);
    return { result: await this.registerValid(user.id, parsed.nick), userId: user.id };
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
