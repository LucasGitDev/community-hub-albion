import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import {
  getBanStatus,
  listBanRolesOfEpisode,
  markBanRoleNotRemoved,
  markBanRoleRemoved,
  markBanRolesGone,
  recordBanRoles,
  type BanRoleRow,
  type DbHandle,
} from "@albion-hub/db";
import { banRoleRemovalMessage, type BanRoleRemovalOutcome, type BanRoleRemovalView, type BanRoleView } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { BAN_ROLE_AUDIT_REASON, planBanRoleRemoval, type MemberRolesSnapshot } from "../domain/ban-role-removal.js";
import { DISCORD_CALL_TIMEOUT, describeDiscordError, describeRoleRemovalError, isUnknownMember } from "../domain/discord-errors.js";
import { DISCORD_GUILD_GATEWAY, type DiscordGuildGateway } from "../bot/discord-guild.gateway.js";

/**
 * Prazo de resposta da requisição de banir ou tentar de novo (TASK-113, proposta).
 *
 * 8 s: o bot leva ~1 requisição por cargo, e o discord.js já espera o `retry-after` do Discord por dentro.
 * Um banimento comum (3 a 10 cargos) termina dentro do prazo; a tela não fica presa num 429 longo. Quando
 * estoura, a passada **não** é cancelada: segue em segundo plano, e o que falta aparece como não removido,
 * "ainda não tentado", até terminar. Quem quiser o restante agora clica em tentar de novo.
 */
export const DEFAULT_BAN_ROLE_BUDGET_MS = 8_000;
export const BAN_ROLE_BUDGET_MS = Symbol("BAN_ROLE_BUDGET_MS");

/**
 * Prazo de **cada** chamada ao Discord (leitura do membro, remoção de um cargo). 20 s: o discord.js já corta cada
 * requisição em 15 s por padrão, então 20 s só pega o que ele deixou passar (retries internos somados). Sem
 * isto, uma chamada que nunca responde prende a passada e a chave dela para sempre.
 */
export const DEFAULT_DISCORD_CALL_TIMEOUT_MS = 20_000;
export const DISCORD_CALL_TIMEOUT_MS = Symbol("DISCORD_CALL_TIMEOUT_MS");

/** Banimento alvo da remoção. `bannedAt` é a chave: um banimento, não o usuário. */
export interface BanRoleTarget {
  userId: string;
  discordId: string;
  bannedAt: Date;
}

export interface RoleRemovalRun {
  /** Resposta da requisição: a passada inteira, ou o estado no prazo. Nunca lança. */
  view: Promise<BanRoleRemovalView>;
  /** A passada inteira, sempre. Útil para teste e para quem precisa esperar o fim. */
  done: Promise<BanRoleRemovalView>;
}

/** Forma do cargo para a API e a tela. */
export function toBanRoleView(row: BanRoleRow): BanRoleView {
  return { roleId: row.roleId, name: row.roleName, status: row.status, reason: row.reason };
}

/**
 * Remove, um a um, os cargos de quem foi banido (TASK-113, BL1). Duas regras governam tudo aqui:
 * 1. os cargos são guardados no banco **antes** de qualquer remoção (ban_roles), então a lista sobrevive
 *    a queda do processo e a uma nova tentativa;
 * 2. cada cargo é independente: um que o Discord recusa não derruba os outros.
 *
 * Duas passadas da mesma pessoa no mesmo banimento viram uma só (dois cliques, ou clique com retry em
 * andamento). A chave é `userId` + `banned_at`: banimento novo nunca reaproveita passada do anterior.
 * Escopo de processo: a aplicação roda num processo só. Com mais de uma instância, seria preciso trava no banco.
 */
@Injectable()
export class BanRoleRemovalService {
  private readonly logger = new Logger("BanRoles");
  private readonly running = new Map<string, RoleRemovalRun>();

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Optional() @Inject(DISCORD_GUILD_GATEWAY) private readonly gateway: DiscordGuildGateway | null = null,
    @Optional() @Inject(BAN_ROLE_BUDGET_MS) private readonly budgetMs: number = DEFAULT_BAN_ROLE_BUDGET_MS,
    @Optional() @Inject(DISCORD_CALL_TIMEOUT_MS) private readonly callTimeoutMs: number = DEFAULT_DISCORD_CALL_TIMEOUT_MS,
  ) {}

  /**
   * Começa a passada, ou acompanha a que já existe para este banimento. `onDone` roda **uma vez** por passada,
   * quando ela termina de verdade (não no prazo): é aí que a timeline publica o resultado completo.
   */
  run(target: BanRoleTarget, onDone: (view: BanRoleRemovalView) => Promise<void> | void): RoleRemovalRun {
    const key = runKey(target);
    const current = this.running.get(key);
    if (current) return current;
    const done = this.execute(target)
      .catch((error: unknown) => {
        // Nunca lança para quem espera: a falha vira "indisponível" e o que já foi gravado continua no banco.
        this.logger.error(`Remoção de cargos de ${target.discordId} interrompida: ${String(error)}`);
        return { outcome: "discord_unavailable" as const, message: banRoleRemovalMessage("discord_unavailable"), roles: [] };
      })
      .then(async (view) => {
        try {
          await onDone(view);
        } catch (error) {
          this.logger.warn(`Publicação do resultado dos cargos falhou: ${String(error)}`);
        }
        return view;
      })
      .finally(() => this.running.delete(key));
    const run: RoleRemovalRun = { done, view: this.untilBudget(done, target) };
    this.running.set(key, run);
    return run;
  }

  /** Corrida entre a passada e o prazo. No prazo, a resposta mostra o estado do banco naquele instante. */
  private untilBudget(done: Promise<BanRoleRemovalView>, target: BanRoleTarget): Promise<BanRoleRemovalView> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => resolve("deadline"), this.budgetMs);
    });
    return Promise.race([done, deadline]).then(async (result) => {
      clearTimeout(timer);
      if (result === "deadline") return this.safeViewOf(target, "in_progress");
      return result;
    });
  }

  private async execute(target: BanRoleTarget): Promise<BanRoleRemovalView> {
    if (!this.gateway) return this.viewOf(target, "bot_off");
    const gateway = this.gateway;
    const episode = { userId: target.userId, bannedAt: target.bannedAt };
    const db = this.handle.db;

    let snapshot: MemberRolesSnapshot;
    try {
      snapshot = await withDeadline(gateway.readMemberRoles(target.discordId), this.callTimeoutMs);
    } catch (error) {
      const outcome: BanRoleRemovalOutcome = isUnknownMember(error) ? "not_in_guild" : "discord_unavailable";
      this.logger.warn(`Cargos de ${target.discordId} não lidos (${outcome}): ${describeDiscordError(error)}`);
      return this.viewOf(target, outcome);
    }

    const plan = planBanRoleRemoval(snapshot);
    // Primeiro guarda (o que já saiu não se perde na queda); depois marca o que o Discord já não mostra.
    await recordBanRoles(db, { ...episode, roles: plan.map((p) => ({ roleId: p.roleId, roleName: p.roleName })) });
    await markBanRolesGone(db, { ...episode, presentRoleIds: plan.map((p) => p.roleId) });

    let outcome: BanRoleRemovalOutcome = "completed";
    for (let index = 0; index < plan.length; index++) {
      const item = plan[index]!;
      if (item.skipReason) {
        await markBanRoleNotRemoved(db, { ...episode, roleId: item.roleId, reason: item.skipReason });
        continue;
      }
      // Desbanido no meio da passada: não começa mais remoção. Uma chamada já em andamento pode terminar depois; o cargo
      // que sair entra como removido **no banimento antigo** (markBanRoleRemoved usa a chave dele), não se perde.
      if (!(await this.stillBanned(target))) {
        await this.leaveRest(target, plan.slice(index), "Desbanido antes da remoção terminar.");
        break;
      }
      try {
        await withDeadline(gateway.removeRole(target.discordId, item.roleId, BAN_ROLE_AUDIT_REASON), this.callTimeoutMs);
        await markBanRoleRemoved(db, { ...episode, roleId: item.roleId });
      } catch (error) {
        if (isUnknownMember(error)) {
          // Saiu do servidor no meio: o resto não tem a quem ser tirado; fica registrado com o motivo.
          await this.leaveRest(target, plan.slice(index), "A pessoa saiu do servidor durante a remoção.");
          outcome = "not_in_guild";
          break;
        }
        // Timeout ou recusa: este cargo fica com o motivo e a passada segue para o próximo. Uma resposta que chegue
        // depois do prazo é descartada (ver withDeadline): não escreve no banco, então não corrompe o estado.
        const reason = describeRoleRemovalError(error);
        this.logger.warn(`Cargo ${item.roleName} de ${target.discordId} não saiu: ${describeDiscordError(error)}`);
        await markBanRoleNotRemoved(db, { ...episode, roleId: item.roleId, reason });
      }
    }
    return this.viewOf(target, outcome);
  }

  /** Ainda é o mesmo banimento vigente? Desbanir, ou banir de novo com outra data, encerra a passada. */
  private async stillBanned(target: BanRoleTarget): Promise<boolean> {
    const status = await getBanStatus(this.handle.db, target.userId);
    return status !== null && status.bannedAt.getTime() === target.bannedAt.getTime();
  }

  private async leaveRest(target: BanRoleTarget, rest: readonly { roleId: string; skipReason: string | null }[], reason: string): Promise<void> {
    for (const item of rest) {
      if (item.skipReason) continue; // já tem o motivo dele
      await markBanRoleNotRemoved(this.handle.db, { userId: target.userId, bannedAt: target.bannedAt, roleId: item.roleId, reason });
    }
  }

  /** Vista que não lança: se o banco cair ao montar a resposta, a tela recebe o desfecho sem a lista. */
  private async safeViewOf(target: BanRoleTarget, outcome: BanRoleRemovalOutcome): Promise<BanRoleRemovalView> {
    try {
      return await this.viewOf(target, outcome);
    } catch (error) {
      this.logger.error(`Lista de cargos de ${target.discordId} indisponível: ${String(error)}`);
      return { outcome, message: banRoleRemovalMessage(outcome), roles: [] };
    }
  }

  private async viewOf(target: BanRoleTarget, outcome: BanRoleRemovalOutcome): Promise<BanRoleRemovalView> {
    const rows = await listBanRolesOfEpisode(this.handle.db, { userId: target.userId, bannedAt: target.bannedAt });
    return { outcome, message: banRoleRemovalMessage(outcome), roles: rows.map(toBanRoleView) };
  }
}

/**
 * Corre a chamada contra um prazo. Quem perde a corrida recebe erro `DISCORD_CALL_TIMEOUT`. A promessa original
 * continua viva; se ela resolver depois, o valor é descartado sem efeito (quem chama já seguiu adiante). O `catch`
 * vazio impede que um erro tardio vire rejeição sem dono.
 */
export function withDeadline<T>(call: Promise<T>, ms: number): Promise<T> {
  call.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`Discord não respondeu em ${ms} ms`), { code: DISCORD_CALL_TIMEOUT })), ms);
  });
  return Promise.race([call, deadline]).finally(() => clearTimeout(timer));
}

function runKey(target: BanRoleTarget): string {
  return `${target.userId}|${target.bannedAt.getTime()}`;
}
