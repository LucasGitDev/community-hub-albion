import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { appSettings } from "./schema.js";

/**
 * Configurações de funcionamento no banco (TASK-122). Só o acesso aos dados: quem decide o que é válido
 * é o serviço de configurações. Valor é texto; nulo = desligado de propósito (a linha impede a env de voltar).
 */

export interface AppSettingRow {
  key: string;
  value: string | null;
  updatedBy: string | null;
  updatedAt: Date;
}

export async function listAppSettingRows(db: Database): Promise<AppSettingRow[]> {
  return db.select({ key: appSettings.key, value: appSettings.value, updatedBy: appSettings.updatedBy, updatedAt: appSettings.updatedAt }).from(appSettings);
}

/** Semente do primeiro boot: só grava se a chave ainda não tem linha. Devolve true quando gravou. */
export async function seedAppSettingIfAbsent(db: Database, key: string, value: string): Promise<boolean> {
  const inserted = await db.insert(appSettings).values({ key, value }).onConflictDoNothing().returning({ key: appSettings.key });
  return inserted.length > 0;
}

export interface SetAppSettingResult {
  previous: string | null;
  current: string | null;
  changed: boolean;
}

/**
 * Grava o valor da chave numa transação. A linha é travada antes de ler o anterior, então duas gravações
 * da mesma chave saem em ordem e a segunda vê o valor da primeira (de/para correto na timeline).
 */
export async function setAppSetting(db: Database, input: { key: string; value: string | null; updatedBy: string }): Promise<SetAppSettingResult> {
  return db.transaction(async (tx) => {
    await tx.insert(appSettings).values({ key: input.key, value: null }).onConflictDoNothing();
    const [row] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, input.key)).for("update");
    const previous = row?.value ?? null;
    const changed = previous !== input.value;
    if (changed) {
      await tx
        .update(appSettings)
        .set({ value: input.value, updatedBy: input.updatedBy, updatedAt: new Date() })
        .where(eq(appSettings.key, input.key));
    }
    return { previous, current: input.value, changed };
  });
}
