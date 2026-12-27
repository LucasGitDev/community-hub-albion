import { and, asc, eq } from "drizzle-orm";
import { eventPublications } from "./schema.js";
import type { Database } from "./client.js";

export type EventPublication = typeof eventPublications.$inferSelect;

export interface InsertEventPublicationInput {
  eventId: string;
  channelId: string;
  messageId: string;
  publishedBy: string;
}

/** Cópias do embed do evento (TASK-062), da mais antiga para a mais nova. */
export function listEventPublications(db: Database, eventId: string): Promise<EventPublication[]> {
  return db.select().from(eventPublications).where(eq(eventPublications.eventId, eventId)).orderBy(asc(eventPublications.createdAt), asc(eventPublications.id));
}

export async function findEventPublication(db: Database, eventId: string, channelId: string): Promise<EventPublication | null> {
  const [row] = await db
    .select()
    .from(eventPublications)
    .where(and(eq(eventPublications.eventId, eventId), eq(eventPublications.channelId, channelId)));
  return row ?? null;
}

/**
 * Grava a cópia publicada. `null` = o canal já tem uma cópia deste evento (outro comando chegou antes):
 * quem chamou apaga a mensagem que acabou de postar.
 */
export async function insertEventPublication(db: Database, input: InsertEventPublicationInput): Promise<EventPublication | null> {
  const [row] = await db
    .insert(eventPublications)
    .values(input)
    .onConflictDoNothing({ target: [eventPublications.eventId, eventPublications.channelId] })
    .returning();
  return row ?? null;
}

/**
 * Troca a mensagem de uma cópia que foi apagada no Discord e repostada. Condicional ao id antigo: com
 * dois comandos ao mesmo tempo só um troca, e `null` diz ao outro que a linha já não é a que ele leu.
 */
export async function replaceEventPublicationMessage(db: Database, id: string, fromMessageId: string, toMessageId: string): Promise<EventPublication | null> {
  const [row] = await db
    .update(eventPublications)
    .set({ messageId: toMessageId })
    .where(and(eq(eventPublications.id, id), eq(eventPublications.messageId, fromMessageId)))
    .returning();
  return row ?? null;
}

/** Remove a cópia cuja mensagem sumiu. Condicional ao id da mensagem, para não apagar a repostagem de outro comando. */
export async function deleteEventPublication(db: Database, id: string, messageId: string): Promise<void> {
  await db.delete(eventPublications).where(and(eq(eventPublications.id, id), eq(eventPublications.messageId, messageId)));
}
