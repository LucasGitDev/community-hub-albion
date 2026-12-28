import { z } from "zod";
import { EVENT_PARTY_SIZE_MAX } from "./event-templates.js";
import { eventStatusLabel, type EventStatus } from "./events.js";

/**
 * Vagas de uma role depois que o evento já existe (TASK-091, ME1 a ME5, doc-005).
 *
 * As vagas nascem copiadas do template e, até esta regra, nada as mexia: se aparecia mais gente, o
 * caller não tinha como abrir lugar. Regras, fonte única para API, painel e testes:
 * - muda em rascunho, aberto, fechado e em andamento; finalizado, cancelado e arquivado recusam;
 * - reduzir abaixo do número de confirmados é recusado, dizendo quantos precisam sair antes: o sistema
 *   não escolhe quem perde a vaga;
 * - aumentar antes do início promove a espera daquela role, em ordem; com o evento em andamento não
 *   promove ninguém sozinho (ME5), e a vaga nova só fica livre para a pergunta da call.
 *
 * O teto por role é o mesmo do template (`EVENT_PARTY_SIZE_MAX`). O máximo de pessoas do template não
 * limita o evento já criado (ME1).
 */

/** Estados em que as vagas ainda podem mudar. O resto recusa com `roleSlotsFrozenError`. */
export const ROLE_SLOTS_EDITABLE_STATUSES: readonly EventStatus[] = ["draft", "open", "closed", "running"];

export const roleSlotsEditable = (status: EventStatus): boolean => ROLE_SLOTS_EDITABLE_STATUSES.includes(status);

/** 409 de quem muda as vagas depois que o evento acabou. Uma frase só, API e painel. */
export const roleSlotsFrozenError = (status: EventStatus): string => `O evento está ${eventStatusLabel(status)}: as vagas não mudam mais.`;

/** Corpo de `PATCH /api/events/:id/roles/:slotId/slots`. Inteiro de 1 até o teto por role. */
export const eventRoleSlotsSchema = z.object({
  slots: z
    .number({ error: "Vagas precisa ser um número inteiro." })
    .int("Vagas precisa ser um número inteiro.")
    .min(1, "Vagas precisa ser pelo menos 1.")
    .max(EVENT_PARTY_SIZE_MAX, `Vagas vai até ${EVENT_PARTY_SIZE_MAX}.`),
});
export type EventRoleSlotsInput = z.output<typeof eventRoleSlotsSchema>;

const plural = (n: number, singular: string, pluralForm: string) => (n === 1 ? singular : pluralForm);

/**
 * Recusa de redução abaixo dos confirmados. Diz o número que dá para ter e quantos precisam sair antes,
 * para o caller saber o que fazer sem adivinhar.
 */
export function roleSlotsReductionError(input: { roleName: string; slots: number; confirmed: number }): string {
  const out = input.confirmed - input.slots;
  const confirmedWord = plural(input.confirmed, "confirmado", "confirmados");
  return `Não dá para reduzir para ${input.slots}: há ${input.confirmed} ${confirmedWord} em ${input.roleName}. Tire ${out} antes.`;
}

/**
 * Efeito de aumentar vagas, escrito antes de salvar (decisão do painel). `null` quando não aumenta.
 * Com inscrições abertas ou fechadas, a espera daquela role sobe na ordem; em andamento ninguém entra
 * sozinho (ME5); em rascunho ainda não há espera.
 */
export function roleSlotsIncreaseEffect(input: { status: EventStatus; added: number; waiting: number }): string | null {
  if (input.added <= 0) return null;
  if (input.status === "running") return "Ninguém entra sozinho com o evento em andamento.";
  const waiting = Math.max(0, input.waiting);
  if (input.status !== "open" && input.status !== "closed") return "A vaga fica livre.";
  if (waiting === 0) return "Ninguém na espera: a vaga fica livre.";
  const promoted = Math.min(input.added, waiting);
  const entry = `${promoted} da espera ${plural(promoted, "entra", "entram")}.`;
  const left = input.added - promoted;
  if (left <= 0) return entry;
  return `${entry} Sobra${left === 1 ? "" : "m"} ${left} ${plural(left, "vaga livre", "vagas livres")}.`;
}
