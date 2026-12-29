import { z } from "zod";

/**
 * Avisos no privado (TASK-109). Só a preferência de quem é dono do saque ou do pedido: convocação para a call e
 * boas-vindas são operacionais e não entram aqui.
 */
export const dmNoticesPreferenceSchema = z.object({ dmNoticesEnabled: z.boolean({ error: "Diga se quer ou não receber os avisos." }) });
export type DmNoticesPreferenceInput = z.output<typeof dmNoticesPreferenceSchema>;

export interface MyNotificationsDto {
  dmNoticesEnabled: boolean;
}
