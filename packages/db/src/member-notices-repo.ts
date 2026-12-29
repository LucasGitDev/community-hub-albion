import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { users } from "./schema.js";

/**
 * Avisos no privado (TASK-109). Só o acesso aos dados: quem decide se envia é o serviço de avisos.
 * A preferência mora na própria linha de `users`; a leitura do destinatário junta o que o envio precisa
 * saber (Discord, banimento, saída da guilda e a preferência), numa consulta só, na hora do envio.
 */

export interface MemberNoticeRecipient {
  userId: string;
  discordId: string;
  dmNoticesEnabled: boolean;
  bannedAt: Date | null;
  leftGuildAt: Date | null;
}

/** Quem não existe fica de fora (null). O serviço trata null como "não envia". */
export async function getMemberNoticeRecipient(db: Database, userId: string): Promise<MemberNoticeRecipient | null> {
  const [row] = await db
    .select({
      userId: users.id,
      discordId: users.discordId,
      dmNoticesEnabled: users.dmNoticesEnabled,
      bannedAt: users.bannedAt,
      leftGuildAt: users.leftGuildAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** Preferência atual de avisos no privado. null = usuário não existe. */
export async function getDmNoticesEnabled(db: Database, userId: string): Promise<boolean | null> {
  const [row] = await db.select({ enabled: users.dmNoticesEnabled }).from(users).where(eq(users.id, userId)).limit(1);
  return row ? row.enabled : null;
}

/** Grava a preferência e devolve o valor gravado. null = usuário não existe (nada gravado). */
export async function setDmNoticesEnabled(db: Database, userId: string, enabled: boolean): Promise<boolean | null> {
  const [row] = await db.update(users).set({ dmNoticesEnabled: enabled }).where(eq(users.id, userId)).returning({ enabled: users.dmNoticesEnabled });
  return row ? row.enabled : null;
}
