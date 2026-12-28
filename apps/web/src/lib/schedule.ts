import { signupsCloseAfterStart, SIGNUPS_CLOSE_AFTER_START_ERROR, type EventDto, type EventStatus, REOPEN_CLOSING_PASSED_ERROR, REOPEN_STARTED_ERROR } from "@albion-hub/shared";

/**
 * Horário do evento no painel (TASK-094, ME7/ME8). Lógica pura: o diálogo só mostra e manda o que sai daqui.
 *
 * Fuso: o campo `datetime-local` não tem fuso. O horário que a pessoa digita é **de Brasília**, então ele
 * vira ISO com `-03:00` fixo (Brasília não tem horário de verão desde 2019). Nunca `new Date("...")` sem
 * fuso: isso usa o fuso do navegador e desloca o horário para quem estiver fora de Brasília.
 */

/** Fuso que a tela diz ao lado do campo. Mesmo fuso de `formatBrasilia` no shared. */
export const SCHEDULE_TIME_ZONE = "America/Sao_Paulo";
const BRASILIA_OFFSET = "-03:00";

/** Valor de um `datetime-local` (`AAAA-MM-DDTHH:mm`) de cada campo. Vazio = sem horário. */
export interface ScheduleDraft {
  startsAt: string;
  signupsCloseAt: string;
}

/** Corpo do PATCH/POST: só os campos que mudaram. `null` limpa, ISO troca, ausente não mexe. */
export type ScheduleBody = { startsAt?: string | null; signupsCloseAt?: string | null };

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: SCHEDULE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** ISO (ou Date) → `AAAA-MM-DDTHH:mm` em Brasília, independente do fuso do navegador. Segundos somem de propósito. */
export function isoToBrasiliaInput(value: string | Date | null): string {
  if (!value) return "";
  const date = typeof value === "string" ? new Date(value) : value;
  const parts = Object.fromEntries(PARTS.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** `AAAA-MM-DDTHH:mm` de Brasília → ISO com instante certo. `""` vira `null` (sem horário). Inválido vira `undefined`. */
export function brasiliaInputToIso(value: string): string | null | undefined {
  if (value.trim() === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}:00${BRASILIA_OFFSET}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * O que mudou entre o gravado e o que está no formulário. Compara no minuto que o campo mostra: um horário
 * gravado com segundos, sem mexer em nada, não vira "mudança" e não é regravado truncado.
 */
export function scheduleBody(current: { startsAt: string | null; signupsCloseAt: string | null }, draft: ScheduleDraft): ScheduleBody {
  const body: ScheduleBody = {};
  // Texto que não virou data nunca entra no corpo: quem chama bloqueia o envio com `scheduleInputInvalid`.
  const start = brasiliaInputToIso(draft.startsAt);
  const close = brasiliaInputToIso(draft.signupsCloseAt);
  if (draft.startsAt !== isoToBrasiliaInput(current.startsAt) && start !== undefined) body.startsAt = start;
  if (draft.signupsCloseAt !== isoToBrasiliaInput(current.signupsCloseAt) && close !== undefined) body.signupsCloseAt = close;
  return body;
}

export const hasScheduleChange = (body: ScheduleBody): boolean => Object.keys(body).length > 0;

/** Algum campo digitado que não virou data (formato quebrado): impede o envio, sem mandar lixo. */
export function scheduleInputInvalid(draft: ScheduleDraft): boolean {
  return brasiliaInputToIso(draft.startsAt) === undefined || brasiliaInputToIso(draft.signupsCloseAt) === undefined;
}

/** Horário gravado de cada campo, para o instante efetivo: o formulário só tem minuto, o gravado tem segundos. */
export interface CurrentSchedule {
  startsAt: string | null;
  signupsCloseAt: string | null;
}

/**
 * Instante efetivo de um campo. Enquanto o texto é o mesmo que o gravado mostra (no minuto), vale o instante
 * gravado com segundos: senão um fechamento às 10:30:30 viraria 10:30:00 e pareceria já passado às 10:30:10.
 * Texto mudado vira o que foi digitado. `undefined` = texto inválido.
 */
export function effectiveInstant(draftValue: string, stored: string | null): string | null | undefined {
  if (draftValue === isoToBrasiliaInput(stored)) return stored;
  return brasiliaInputToIso(draftValue);
}

/** Frase da ordem entre fechamento e início, a mesma da API, ou `null`. Só confere quando os dois valores estão no formulário. */
export function scheduleOrderError(draft: ScheduleDraft, current?: CurrentSchedule): string | null {
  const start = current ? effectiveInstant(draft.startsAt, current.startsAt) : brasiliaInputToIso(draft.startsAt);
  const close = current ? effectiveInstant(draft.signupsCloseAt, current.signupsCloseAt) : brasiliaInputToIso(draft.signupsCloseAt);
  if (!start || !close) return null;
  return signupsCloseAfterStart(new Date(start), new Date(close)) ? SIGNUPS_CLOSE_AFTER_START_ERROR : null;
}

/**
 * Aviso antes de salvar: inscrição aberta com fechamento que já passou. O servidor fecha no próximo ciclo
 * automático, então o texto diz "em instantes", não "agora".
 */
export function closingPassedWhileOpen(status: EventStatus, draft: ScheduleDraft, now: number, current?: CurrentSchedule): boolean {
  const close = current ? effectiveInstant(draft.signupsCloseAt, current.signupsCloseAt) : brasiliaInputToIso(draft.signupsCloseAt);
  return status === "open" && typeof close === "string" && new Date(close).getTime() <= now;
}

/** Início e fechamento já passados: a reabertura só sai com um horário novo ou nenhum (ME7). */
export interface ReopenBlockers {
  startedPassed: boolean;
  closingPassed: boolean;
}

/** Bloqueios de reabertura a partir do que está **no formulário**, não do gravado: é isso que libera o botão. */
export function reopenBlockers(draft: ScheduleDraft, now: number, current?: CurrentSchedule): ReopenBlockers {
  const start = current ? effectiveInstant(draft.startsAt, current.startsAt) : brasiliaInputToIso(draft.startsAt);
  const close = current ? effectiveInstant(draft.signupsCloseAt, current.signupsCloseAt) : brasiliaInputToIso(draft.signupsCloseAt);
  return {
    startedPassed: typeof start === "string" && new Date(start).getTime() <= now,
    closingPassed: typeof close === "string" && new Date(close).getTime() <= now,
  };
}

/** Quem não tem horário passado reabre direto, com um diálogo curto. Quem tem, precisa resolver antes. */
export const needsReopenSchedule = (blockers: ReopenBlockers): boolean => blockers.startedPassed || blockers.closingPassed;

/** Frases de porque a reabertura pede horário. Vêm do shared: a API diz a mesma coisa. */
export const REOPEN_BLOCKER_TEXT = {
  startedPassed: REOPEN_STARTED_ERROR,
  closingPassed: REOPEN_CLOSING_PASSED_ERROR,
} as const;

/** Rascunho inicial a partir do evento gravado. */
export const draftFromEvent = (event: Pick<EventDto, "startsAt" | "signupsCloseAt">): ScheduleDraft => ({
  startsAt: isoToBrasiliaInput(event.startsAt),
  signupsCloseAt: isoToBrasiliaInput(event.signupsCloseAt),
});
