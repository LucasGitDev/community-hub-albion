import { z } from "zod";
import { amountSchema } from "./currency.js";
import { BUFFUNFA_ROLE_MAX, type BuffunfaRange } from "./event-templates.js";
import { eventStatusLabel, type EventStatus } from "./events.js";
import { measuredPresenceBp, type SplitPresenceDto } from "./loot-split.js";

/**
 * Ganho de Buffunfa por participação em evento (TASK-057, F6-8 a F6-11).
 *
 * Tudo aqui é função pura. A prévia (`attendanceRows`) é a **mesma** conta que o servidor usa para
 * gravar no ledger, e o recibo (`attendanceReceiptRows`) é a leitura dos lançamentos gravados — pelo
 * mesmo motivo do loot split: o número conferido na tela precisa ser o número creditado, inclusive no
 * corte dos 90%, e depois do pagamento ele não pode mudar porque alguém editou a presença.
 *
 * As três regras que este módulo faz valer:
 * - o valor é **por role** e vale o do fechamento para todos daquela role (F6-9), então nada aqui
 *   olha para o instante da inscrição — só para a role;
 * - presença é **binária**: 90% ou mais paga cheio, abaixo disso paga nada (F6-10). Não existe
 *   proporcional. O número sobre o qual o corte cai é a **presença do fechamento** (PE5): nasce da
 *   medição da call — "tempo de vida da call" a partir da primeira entrada no canal (TASK-073), não do
 *   início do evento — e o caller edita por cima na mesma tela do loot split. Duas medidas de presença
 *   no mesmo evento fariam ele ajustar uma e não entender por que a outra não mudou;
 * - evento sem canal de voz carimbado não paga a ninguém (F6-11), e o motivo aparece linha a linha
 *   em vez de a tabela vir vazia sem explicação.
 */

/** Corte de presença em basis points do tempo de vida da call: 90% (F6-10). */
export const ATTENDANCE_MIN_PRESENCE_BP = 9000;

/**
 * Presença medida em basis points da janela; 0 quando não houve janela medida. É a mesma conta do loot
 * split, e mora lá: as duas telas leem o mesmo relógio, sempre (Q6).
 */
export const attendancePresenceBp = measuredPresenceBp;

/**
 * Bateu o corte? Comparação em inteiros de propósito: com divisão em ponto flutuante, quem ficou
 * exatamente 90% cairia ou não conforme o arredondamento. O número comparado é a **presença do
 * fechamento** (PE5), já com a edição do caller aplicada.
 */
export function meetsAttendance(presenceBp: number): boolean {
  return presenceBp >= ATTENDANCE_MIN_PRESENCE_BP;
}

/** Por que uma pessoa que esteve no evento não recebe. Um motivo por linha, sempre o primeiro que bate. */
export type AttendanceSkipReason = "no_channel" | "not_signed_up" | "waitlisted" | "no_account" | "below_presence" | "zero_value" | "not_paid";

/** Frase curta do motivo, para a tabela do fechamento. */
export const ATTENDANCE_SKIP_LABELS: Record<AttendanceSkipReason, string> = {
  no_channel: "evento sem canal medido",
  not_signed_up: "não estava inscrito",
  waitlisted: "ficou na espera",
  no_account: "sem conta no painel",
  below_presence: "presença abaixo de 90%",
  zero_value: "role sem valor definido",
  not_paid: "não recebeu no fechamento",
};

/** Uma linha do pagamento de Buffunfa: quem, por qual role, quanto e — quando não recebe — por quê. */
export interface AttendanceRow {
  /** `discordUserId`: existe com ou sem conta no painel, igual à tabela do split. */
  key: string;
  userId: string | null;
  /** Já resolvido: quem não tem conta aparece como "Discord 1234", nunca como linha sem nome. */
  nick: string;
  roleName: string | null;
  presenceMs: number;
  presenceBp: number;
  /** Valor da role no fechamento, mesmo quando a linha não recebe: é o que explica o número. */
  roleValue: bigint;
  amount: bigint;
  skip: AttendanceSkipReason | null;
  /**
   * A presença desta pessoa foi editada depois do pagamento? Só o recibo liga isto (a prévia não tem
   * pagamento para comparar): o caller vê que a presença mostrada hoje não é a que pagou.
   */
  presenceEditedAfterPayment: boolean;
}

export interface AttendanceInput {
  /** Tempo de vida da call em ms. */
  windowMs: number;
  /** Evento tem `presence_channel_id`? Sem ele ninguém recebe (F6-11). */
  measured: boolean;
  /** Valor vigente por nome de role, no fechamento (F6-9). */
  valueByRole: ReadonlyMap<string, bigint>;
  /**
   * Quem ficou na espera sem ser aceito conta 0% (ME9)? `false` = evento antigo, com a regra antiga:
   * a espera conta a presença medida e o motivo "ficou na espera" não aparece para ele.
   */
  waitlistZeroes: boolean;
}

const nickOf = (nick: string | null, discordUserId: string): string => nick ?? `Discord ${discordUserId.slice(-4)}`;

/** Valor da role no fechamento; role sem nome ou sem valor cadastrado conta como zero. */
const roleValueOf = (roleName: string | null, valueByRole: ReadonlyMap<string, bigint>): bigint => (roleName && valueByRole.get(roleName)) || 0n;

/**
 * Motivo de quem está na presença, na ordem, com a conta de hoje (prévia e recibo sem lançamento).
 * Quem ficou na espera e não chegou a 90% é dito assim, e não como "presença baixa"; quem o caller
 * subiu para 90% ou mais passa direto e recebe (ME9).
 */
function currentSkip(p: SplitPresenceDto, input: Pick<AttendanceInput, "measured" | "waitlistZeroes">, roleValue: bigint): AttendanceSkipReason | null {
  if (!input.measured) return "no_channel";
  if (!p.signedUp || !p.roleName) return "not_signed_up";
  if (p.waitlisted && input.waitlistZeroes && !meetsAttendance(p.presenceBp)) return "waitlisted";
  if (p.userId === null) return "no_account";
  if (!meetsAttendance(p.presenceBp)) return "below_presence";
  return roleValue <= 0n ? "zero_value" : null;
}

/** Uma linha a partir da presença medida, com o que a linha vai receber e o motivo (se não recebe). */
function rowFrom(
  p: SplitPresenceDto,
  o: { nick: string | null; roleName: string | null; roleValue: bigint; amount: bigint; skip: AttendanceSkipReason | null; presenceEditedAfterPayment: boolean },
): AttendanceRow {
  return {
    key: p.discordUserId,
    userId: p.userId,
    nick: nickOf(o.nick, p.discordUserId),
    roleName: o.roleName,
    presenceMs: p.presenceMs,
    presenceBp: p.presenceBp,
    roleValue: o.roleValue,
    amount: o.amount,
    skip: o.skip,
    presenceEditedAfterPayment: o.presenceEditedAfterPayment,
  };
}

/** Quem recebe primeiro, maior presença antes; empate pelo tempo medido e depois pelo nome. */
const sortRows = (rows: AttendanceRow[]): AttendanceRow[] =>
  rows.sort((a, b) => (a.skip === null ? 0 : 1) - (b.skip === null ? 0 : 1) || b.presenceBp - a.presenceBp || b.presenceMs - a.presenceMs || a.nick.localeCompare(b.nick, "pt-BR"));

/**
 * Transforma a presença medida do evento nas linhas da **prévia**, antes do pagamento: quem recebe
 * hoje, com o valor de hoje. Quem não recebe continua na lista com o motivo — o caller precisa ver que
 * a pessoa apareceu e ficou de fora, senão o "não recebi" vira conversa sem registro.
 */
export function attendanceRows(present: readonly SplitPresenceDto[], input: AttendanceInput): AttendanceRow[] {
  return sortRows(
    present.map((p) => {
      const roleValue = roleValueOf(p.roleName, input.valueByRole);
      // PE5: a presença que conta é a do fechamento — a medida, ou a que o caller editou por cima.
      const skip = currentSkip(p, input, roleValue);
      return rowFrom(p, { nick: p.nick, roleName: p.roleName, roleValue, amount: skip === null ? roleValue : 0n, skip, presenceEditedAfterPayment: false });
    }),
  );
}

/** Lançamento `event_attendance` gravado no pagamento: é o que o recibo mostra para quem recebeu. */
export interface ReceiptCredit {
  userId: string;
  discordUserId: string;
  nick: string | null;
  /** Role com que a pessoa foi paga, lida do memo do lançamento. */
  roleName: string | null;
  amount: bigint;
}

export interface AttendanceReceiptInput extends AttendanceInput {
  /** Um por pessoa paga: o que de fato saiu do ledger para este evento. */
  credits: readonly ReceiptCredit[];
  /** `discordUserId`s cuja presença foi editada depois de `buffunfa_paid_at`. */
  editedAfterPayment: ReadonlySet<string>;
}

/**
 * Recibo depois do pagamento: quem recebeu e quanto vêm dos lançamentos gravados, e nunca da conta de
 * hoje (que muda quando a presença é editada). Regras:
 * - quem tem lançamento recebe o valor dele, seja qual for a presença atual, e aparece mesmo se já não
 *   estiver na lista de presença;
 * - quem não tem lançamento fica com 0 e o motivo da conta de hoje, quando ela dá um — com um motivo
 *   que não é "não recebeu" só se a presença não foi editada depois do pagamento;
 * - quem não tem lançamento e teve a presença editada depois, ou cuja conta de hoje diria que recebe,
 *   leva `not_paid`: o motivo da época não se sabe mais.
 * A presença mostrada é a atual; `presenceEditedAfterPayment` diz quando ela já não é a que pagou.
 */
export function attendanceReceiptRows(present: readonly SplitPresenceDto[], input: AttendanceReceiptInput): AttendanceRow[] {
  const creditByUser = new Map(input.credits.map((c) => [c.userId, c]));
  const paidListed = new Set<string>();
  const rows: AttendanceRow[] = [];
  for (const p of present) {
    const edited = input.editedAfterPayment.has(p.discordUserId);
    const credit = p.userId === null ? undefined : creditByUser.get(p.userId);
    if (credit) {
      paidListed.add(credit.userId);
      rows.push(rowFrom(p, { nick: p.nick ?? credit.nick, roleName: credit.roleName ?? p.roleName, roleValue: credit.amount, amount: credit.amount, skip: null, presenceEditedAfterPayment: edited }));
      continue;
    }
    const roleValue = roleValueOf(p.roleName, input.valueByRole);
    const skip = edited ? "not_paid" : (currentSkip(p, input, roleValue) ?? "not_paid");
    rows.push(rowFrom(p, { nick: p.nick, roleName: p.roleName, roleValue, amount: 0n, skip, presenceEditedAfterPayment: edited }));
  }
  // Quem recebeu e já não está na lista de presença continua no recibo, com o que foi gravado.
  for (const credit of input.credits) {
    if (paidListed.has(credit.userId)) continue;
    rows.push({
      key: credit.discordUserId,
      userId: credit.userId,
      nick: nickOf(credit.nick, credit.discordUserId),
      roleName: credit.roleName,
      presenceMs: 0,
      presenceBp: 0,
      roleValue: credit.amount,
      amount: credit.amount,
      skip: null,
      presenceEditedAfterPayment: input.editedAfterPayment.has(credit.discordUserId),
    });
  }
  return sortRows(rows);
}

/** Total de Buffunfa que o fechamento vai criar. É criação do nada: quem olha isto precisa do número. */
export function attendanceTotal(rows: readonly AttendanceRow[]): bigint {
  return rows.reduce((sum, row) => sum + row.amount, 0n);
}

/** Memo do lançamento: o extrato do membro precisa dizer de qual evento e de qual role veio. */
export function attendanceMemo(eventName: string, roleName: string): string {
  return `Presença em ${eventName} (${roleName})`;
}

/**
 * Role lida do memo. Casa primeiro com as roles do evento, a de nome mais longo antes: nome de role e de
 * evento podem ter parênteses. Sem casar (role renomeada), vale o último parêntese; `null` se não houver.
 */
export function attendanceRoleFromMemo(memo: string | null, roleNames: Iterable<string> = []): string | null {
  if (memo === null) return null;
  const known = [...roleNames].sort((a, b) => b.length - a.length).find((name) => memo.endsWith(` (${name})`));
  return known ?? memo.match(/\(([^()]+)\)$/)?.[1] ?? null;
}

/* ------------------------------------------------------------------- dtos */

/**
 * Troca do valor de Buffunfa do evento, em lote ou por role (TASK-072): qualquer inteiro de zero ao
 * teto do sistema, só até o fechamento. O mesmo corpo serve às duas rotas — o alvo está na URL, não
 * no JSON, então não existe um jeito de pedir o lote "sem querer".
 */
export const eventRoleBuffunfaSchema = z.object({
  value: amountSchema("O valor de Buffunfa", " de Buffunfa").refine((v) => v <= BUFFUNFA_ROLE_MAX, `O valor de Buffunfa vai até ${BUFFUNFA_ROLE_MAX}.`),
});
export type EventRoleBuffunfaInput = z.output<typeof eventRoleBuffunfaSchema>;

/** Linha do pagamento como a API devolve. Valores em string (Q20). */
export interface EventAttendanceLineDto {
  key: string;
  userId: string | null;
  nick: string;
  roleName: string | null;
  presenceMs: number;
  presenceBp: number;
  roleValue: string;
  amount: string;
  skip: AttendanceSkipReason | null;
  presenceEditedAfterPayment: boolean;
}

/** Prévia (antes) e recibo (depois) do pagamento: mesma forma, para a tela não ter dois desenhos. */
export interface EventAttendanceDto {
  /** Tempo de vida da call em ms; 0 quando o evento não tem janela medida. */
  windowMs: number;
  /** Evento tem canal de presença carimbado? False = ninguém recebe (F6-11). */
  measured: boolean;
  /** Já pago? Então as linhas são o recibo dos lançamentos gravados, e o ledger é imutável (AC#6). */
  paidAt: string | null;
  lines: EventAttendanceLineDto[];
  /** Soma do que vai ser (ou foi) criado, como string. */
  total: string;
}

export const attendanceLineToDto = (row: AttendanceRow): EventAttendanceLineDto => ({
  key: row.key,
  userId: row.userId,
  nick: row.nick,
  roleName: row.roleName,
  presenceMs: row.presenceMs,
  presenceBp: row.presenceBp,
  roleValue: row.roleValue.toString(),
  amount: row.amount.toString(),
  skip: row.skip,
  presenceEditedAfterPayment: row.presenceEditedAfterPayment,
});

export const attendanceLineFromDto = (dto: EventAttendanceLineDto): AttendanceRow => ({
  key: dto.key,
  userId: dto.userId,
  nick: dto.nick,
  roleName: dto.roleName,
  presenceMs: dto.presenceMs,
  presenceBp: dto.presenceBp,
  roleValue: BigInt(dto.roleValue),
  amount: BigInt(dto.amount),
  skip: dto.skip,
  presenceEditedAfterPayment: dto.presenceEditedAfterPayment,
});

/** Faixa da role do evento, já em bigint, para a tela e o servidor checarem a mesma coisa. */
export const roleBuffunfaRange = (role: { buffunfaMin: string; buffunfaMax: string }): BuffunfaRange => ({ min: BigInt(role.buffunfaMin), max: BigInt(role.buffunfaMax) });

/**
 * Prêmio por role muda até a Buffunfa ser paga, em qualquer estado aceito: rascunho, aberto, fechado,
 * em andamento e finalizado (TASK-090, ME1). Cancelado e arquivado recusam, com o mesmo 409 nos dois
 * lados (API e painel). Pago é outra recusa, dita pelo repo sob trava.
 */
export const ROLE_BUFFUNFA_EDITABLE_STATUSES: readonly EventStatus[] = ["draft", "open", "closed", "running", "finished"];

export const roleBuffunfaEditable = (status: EventStatus): boolean => ROLE_BUFFUNFA_EDITABLE_STATUSES.includes(status);

/** 409 de quem muda o prêmio em cancelado ou arquivado. Uma frase só, API e painel. */
export const roleBuffunfaFrozenError = (status: EventStatus): string => `O evento está ${eventStatusLabel(status)}: o prêmio por role não muda mais.`;

/** Percentual do corte, lido da constante (ATTENDANCE_MIN_PRESENCE_BP), para embed e painel dizerem o mesmo número. */
export const ATTENDANCE_MIN_PERCENT = ATTENDANCE_MIN_PRESENCE_BP / 100;

/** A condição do prêmio, dita uma vez por evento (embed e lista do membro). */
export const attendancePrizeNotice = (): string => `Prêmio em Buffunfa: precisa de ${ATTENDANCE_MIN_PERCENT}% de presença na call.`;
