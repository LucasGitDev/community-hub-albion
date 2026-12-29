import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { blacklistAlerts, users } from "./schema.js";

/**
 * Avisos à staff sobre alguém da blacklist (TASK-114.04, BL5). Só o acesso aos dados: quem decide se avisa é o serviço.
 */

/** Tipos de aviso: entrou no servidor, registrou nick, se inscreveu em evento. Um por pessoa e tipo a cada 24 h. */
export type BlacklistAlertKind = "join" | "nick" | "signup";

/** Janela do BL5: no máximo um aviso por pessoa e tipo em 24 h. */
export const BLACKLIST_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Reserva o aviso numa única instrução. Cabe quando não há aviso da mesma pessoa e tipo nas últimas 24 h: cria a linha
 * ou atualiza a antiga (que já expirou). Duas chamadas simultâneas: a primeira grava, a segunda não casa o WHERE e
 * volta vazia. Devolve o instante gravado (para `releaseBlacklistAlert`), ou null quando não coube.
 */
export async function reserveBlacklistAlert(db: Database, input: { discordId: string; kind: BlacklistAlertKind; now: Date }): Promise<Date | null> {
  const cutoff = new Date(input.now.getTime() - BLACKLIST_ALERT_WINDOW_MS);
  const rows = await db
    .insert(blacklistAlerts)
    .values({ discordId: input.discordId, kind: input.kind, lastAlertAt: input.now })
    .onConflictDoUpdate({
      target: [blacklistAlerts.discordId, blacklistAlerts.kind],
      set: { lastAlertAt: input.now },
      setWhere: sql`${blacklistAlerts.lastAlertAt} < ${cutoff.toISOString()}::timestamptz`,
    })
    .returning({ discordId: blacklistAlerts.discordId });
  return rows.length > 0 ? input.now : null;
}

/**
 * Libera a reserva quando o Discord recusou o envio, para a próxima tentativa poder avisar. Só apaga se a linha ainda
 * tem o instante desta reserva, então não derruba uma reserva mais nova. Antes da reserva a linha estava expirada,
 * então apagar não muda a regra das 24 h.
 */
export async function releaseBlacklistAlert(db: Database, input: { discordId: string; kind: BlacklistAlertKind; reservedAt: Date }): Promise<void> {
  await db
    .delete(blacklistAlerts)
    .where(and(eq(blacklistAlerts.discordId, input.discordId), eq(blacklistAlerts.kind, input.kind), eq(blacklistAlerts.lastAlertAt, input.reservedAt)));
}

/** Dados da conta que entram na coincidência com a blacklist. Sem conta, o serviço usa só o que o Discord informou. */
export interface AlertPersonRow {
  userId: string;
  discordId: string;
  discordUsername: string;
  gameNick: string | null;
  albionPlayerId: string | null;
}

/** Conta do painel pelo id interno (registro e inscrição já têm o usuário). */
export async function findAlertPersonByUserId(db: Database, userId: string): Promise<AlertPersonRow | null> {
  const [row] = await db
    .select({ userId: users.id, discordId: users.discordId, discordUsername: users.discordUsername, gameNick: users.gameNick, albionPlayerId: users.albionPlayerId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** Conta do painel pelo snowflake do Discord (entrada no servidor pode não ter conta). */
export async function findAlertPersonByDiscordId(db: Database, discordId: string): Promise<AlertPersonRow | null> {
  const [row] = await db
    .select({ userId: users.id, discordId: users.discordId, discordUsername: users.discordUsername, gameNick: users.gameNick, albionPlayerId: users.albionPlayerId })
    .from(users)
    .where(eq(users.discordId, discordId))
    .limit(1);
  return row ?? null;
}
