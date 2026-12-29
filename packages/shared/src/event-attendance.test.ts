import { describe, expect, it } from "vitest";
import {
  ATTENDANCE_MIN_PRESENCE_BP,
  ATTENDANCE_SKIP_LABELS,
  attendanceMemo,
  attendancePresenceBp,
  attendanceReceiptRows,
  attendanceRoleFromMemo,
  attendanceRows,
  attendanceTotal,
  eventRoleBuffunfaSchema,
  meetsAttendance,
  type AttendanceInput,
  type AttendanceReceiptInput,
  type ReceiptCredit,
} from "./event-attendance.js";
import { buffunfaSuggestionText, formatBuffunfaRange, inBuffunfaRange, isBuffunfaValue } from "./event-templates.js";
import { measuredPresenceBp, type SplitPresenceDto } from "./loot-split.js";

const HOUR = 3_600_000;

/**
 * Uma pessoa da call. `presenceBp` acompanha a medição por padrão — é o que o repo faz quando o caller
 * não editou nada (PE3) — e os casos da PE5 passam o número editado à mão.
 */
const person = (over: Partial<SplitPresenceDto> = {}): SplitPresenceDto => {
  const presenceMs = over.presenceMs ?? HOUR;
  return {
    discordUserId: "111",
    userId: "u-1",
    nick: "Tanque",
    signedUp: true,
    waitlisted: false,
    roleName: "Tank",
    presenceMs,
    presenceBp: measuredPresenceBp(presenceMs, HOUR),
    measuredPresenceBp: measuredPresenceBp(presenceMs, HOUR),
    ...over,
  };
};

const input = (over: Partial<AttendanceInput> = {}): AttendanceInput => ({
  windowMs: HOUR,
  measured: true,
  waitlistZeroes: true,
  valueByRole: new Map([
    ["Tank", 40n],
    ["DPS", 10n],
  ]),
  ...over,
});

describe("faixa de Buffunfa da role (F6-8)", () => {
  it("o valor precisa caber entre mínimo e máximo", () => {
    expect(inBuffunfaRange(20n, { min: 10n, max: 40n })).toBe(true);
    expect(inBuffunfaRange(10n, { min: 10n, max: 40n })).toBe(true);
    expect(inBuffunfaRange(40n, { min: 10n, max: 40n })).toBe(true);
    expect(inBuffunfaRange(9n, { min: 10n, max: 40n })).toBe(false);
    expect(inBuffunfaRange(41n, { min: 10n, max: 40n })).toBe(false);
  });

  it("escreve a faixa para gente", () => {
    expect(formatBuffunfaRange({ min: 10n, max: 40n })).toBe("10 a 40 BUF");
    expect(formatBuffunfaRange({ min: 25n, max: 25n })).toBe("25 BUF");
    expect(formatBuffunfaRange({ min: 0n, max: 0n })).toBe("0 BUF");
    expect(buffunfaSuggestionText({ min: 10n, max: 40n })).toBe("template sugere 10 a 40 BUF");
  });

  // TASK-072: no evento quem manda é o teto do sistema, não a faixa que o template escreveu.
  it("o valor do evento vai de zero ao teto do sistema, independente da faixa do template", () => {
    expect(isBuffunfaValue(0n)).toBe(true);
    expect(isBuffunfaValue(500n)).toBe(true);
    expect(isBuffunfaValue(10_000n)).toBe(true);
    expect(isBuffunfaValue(10_001n)).toBe(false);
    expect(isBuffunfaValue(-1n)).toBe(false);
  });

  it("o valor enviado pela API é inteiro e sem sinal", () => {
    expect(eventRoleBuffunfaSchema.parse({ value: "25" }).value).toBe(25n);
    expect(eventRoleBuffunfaSchema.parse({ value: 0 }).value).toBe(0n);
    expect(eventRoleBuffunfaSchema.safeParse({ value: "-5" }).success).toBe(false);
    expect(eventRoleBuffunfaSchema.safeParse({ value: "2,5" }).success).toBe(false);
    expect(eventRoleBuffunfaSchema.safeParse({ value: "10001" }).success).toBe(false);
  });
});

describe("corte de presença (F6-10)", () => {
  it("90% em ponto é dentro; um centésimo de por cento abaixo é fora", () => {
    expect(ATTENDANCE_MIN_PRESENCE_BP).toBe(9000);
    expect(meetsAttendance(9000)).toBe(true);
    expect(meetsAttendance(8999)).toBe(false);
    expect(meetsAttendance(10_000)).toBe(true);
    // Sem janela medida não existe "bateu": a presença é zero, e zero não bate corte nenhum.
    expect(meetsAttendance(measuredPresenceBp(HOUR, 0))).toBe(false);
  });

  it("o corte cai sobre a presença do fechamento, que o caller pode ter editado (PE5)", () => {
    // Ficou 40% na call e não bateria; o caller reconheceu a participação e pôs 100%.
    const subiu = attendanceRows([person({ presenceMs: HOUR * 0.4, presenceBp: 10_000 })], input());
    expect(subiu[0]!.skip).toBeNull();
    expect(subiu[0]!.amount).toBe(40n);

    // Ficou a call inteira, mas o caller sabe que ele estava ausente: zerou, e o prêmio cai junto.
    const desceu = attendanceRows([person({ presenceMs: HOUR, presenceBp: 0 })], input());
    expect(desceu[0]!.skip).toBe("below_presence");
    expect(desceu[0]!.amount).toBe(0n);
  });

  it("o percentual mostrado nunca passa de 100%", () => {
    expect(attendancePresenceBp(HOUR / 2, HOUR)).toBe(5000);
    expect(attendancePresenceBp(HOUR * 2, HOUR)).toBe(10_000);
    expect(attendancePresenceBp(HOUR, 0)).toBe(0);
  });
});

describe("linhas do pagamento (F6-9, F6-10, F6-11)", () => {
  it("quem bateu os 90% recebe o valor cheio da role, sem proporcional", () => {
    const rows = attendanceRows([person({ presenceMs: HOUR * 0.95 })], input());
    expect(rows[0]!.skip).toBeNull();
    expect(rows[0]!.amount).toBe(40n);
    expect(attendanceTotal(rows)).toBe(40n);
  });

  it("todo mundo da mesma role recebe o mesmo valor, seja qual for a presença acima do corte", () => {
    const rows = attendanceRows(
      [person({ discordUserId: "1", userId: "u-1", presenceMs: HOUR }), person({ discordUserId: "2", userId: "u-2", nick: "Outro", presenceMs: HOUR * 0.91 })],
      input(),
    );
    expect(rows.map((r) => r.amount)).toEqual([40n, 40n]);
  });

  it("abaixo do corte não recebe nada e a linha diz por quê", () => {
    const rows = attendanceRows([person({ presenceMs: HOUR * 0.89 })], input());
    expect(rows[0]!.skip).toBe("below_presence");
    expect(rows[0]!.amount).toBe(0n);
    expect(attendanceTotal(rows)).toBe(0n);
  });

  it("evento sem canal medido não paga a ninguém", () => {
    const rows = attendanceRows([person()], input({ measured: false, windowMs: 0 }));
    expect(rows[0]!.skip).toBe("no_channel");
    expect(attendanceTotal(rows)).toBe(0n);
  });

  it("presente sem inscrição, sem conta e role sem valor ficam de fora, cada um com seu motivo", () => {
    const rows = attendanceRows(
      [
        person({ discordUserId: "1", signedUp: false, roleName: null }),
        person({ discordUserId: "2", userId: null }),
        person({ discordUserId: "3", roleName: "Scout" }),
      ],
      input(),
    );
    expect(rows.map((r) => r.skip)).toEqual(["not_signed_up", "no_account", "zero_value"]);
    expect(rows.every((r) => r.amount === 0n)).toBe(true);
  });

  describe("quem ficou na espera (ME9)", () => {
    // Na espera, a presença que vale é zero (regra nova): o motivo precisa dizer isso, não "presença baixa".
    const waiting = (over: Partial<SplitPresenceDto> = {}) => person({ waitlisted: true, presenceBp: 0, ...over });

    it("não recebe e o motivo é 'ficou na espera', não 'presença baixa'", () => {
      const rows = attendanceRows([waiting()], input());
      expect(rows[0]!.skip).toBe("waitlisted");
      expect(ATTENDANCE_SKIP_LABELS[rows[0]!.skip!]).toBe("ficou na espera");
      expect(rows[0]!.amount).toBe(0n);
    });

    it("o motivo ganha de 'sem conta no painel' para quem está na espera", () => {
      expect(attendanceRows([waiting({ userId: null })], input())[0]!.skip).toBe("waitlisted");
    });

    it("o caller que sobe a presença para 90% ou mais faz a pessoa receber", () => {
      const rows = attendanceRows([waiting({ presenceBp: 9000 })], input());
      expect(rows[0]!.skip).toBeNull();
      expect(rows[0]!.amount).toBe(40n);
    });

    it("evento de regra antiga: quem está na espera segue a medição, como antes", () => {
      const rows = attendanceRows([person({ waitlisted: true })], input({ waitlistZeroes: false }));
      expect(rows[0]!.skip).toBeNull();
      expect(rows[0]!.amount).toBe(40n);
    });
  });

  it("quem recebe aparece antes de quem não recebe", () => {
    const rows = attendanceRows([person({ discordUserId: "1", presenceMs: 0 }), person({ discordUserId: "2", userId: "u-2", nick: "Cheio" })], input());
    expect(rows.map((r) => r.nick)).toEqual(["Cheio", "Tanque"]);
  });

  it("o memo diz o evento e a role", () => {
    expect(attendanceMemo("DG de grupo", "Tank")).toBe("Presença em DG de grupo (Tank)");
  });
});

/* ------------------------------------------------------------ recibo (fix) */

describe("recibo da Buffunfa paga (fix)", () => {
  /** Lançamento `event_attendance` gravado no pagamento, por userId. */
  const credit = (over: Partial<ReceiptCredit> = {}): ReceiptCredit => ({ userId: "u-1", discordUserId: "111", nick: "Tanque", roleName: "Tank", amount: 40n, ...over });

  const receipt = (present: readonly SplitPresenceDto[], over: Partial<AttendanceReceiptInput> = {}) =>
    attendanceReceiptRows(present, { ...input(), credits: [], editedAfterPayment: new Set(), ...over });

  it("quem tem lançamento recebe o valor do lançamento, seja qual for a presença atual", () => {
    // Zerou a presença depois de pago: o lançamento continua valendo e a linha continua paga.
    const rows = receipt([person({ presenceMs: 0, presenceBp: 0 })], { credits: [credit()], editedAfterPayment: new Set(["111"]) });
    expect(rows[0]).toMatchObject({ amount: 40n, skip: null, roleValue: 40n, presenceBp: 0, presenceEditedAfterPayment: true });
    expect(attendanceTotal(rows)).toBe(40n);
  });

  it("quem tem lançamento e saiu da lista de presença continua na lista, com o valor gravado", () => {
    const rows = receipt([], { credits: [credit({ userId: "u-2", discordUserId: "222", nick: "Saiu", roleName: "DPS", amount: 10n })] });
    expect(rows).toEqual([
      expect.objectContaining({ key: "222", userId: "u-2", nick: "Saiu", roleName: "DPS", amount: 10n, skip: null, presenceEditedAfterPayment: false }),
    ]);
  });

  it("quem não tem lançamento e a conta atual dá motivo mostra esse motivo", () => {
    const rows = receipt([person({ discordUserId: "9", userId: "u-9", presenceMs: HOUR * 0.5 })]);
    expect(rows[0]).toMatchObject({ amount: 0n, skip: "below_presence" });
  });

  it("quem não tem lançamento e a conta atual diria que recebe leva o motivo 'não recebeu no fechamento'", () => {
    const rows = receipt([person({ discordUserId: "9", userId: "u-9", presenceMs: HOUR })]);
    expect(rows[0]).toMatchObject({ amount: 0n, skip: "not_paid", presenceEditedAfterPayment: false });
    expect(ATTENDANCE_SKIP_LABELS.not_paid).toBe("não recebeu no fechamento");
  });

  it("quem não tem lançamento e teve a presença editada depois vai para 'não recebeu', sem o motivo da época", () => {
    // Abaixo do corte hoje, mas a edição foi depois do pagamento: o motivo de antes não se sabe mais.
    const rows = receipt([person({ discordUserId: "9", userId: "u-9", presenceMs: HOUR * 0.5, presenceBp: 9_500 })], {
      editedAfterPayment: new Set(["9"]),
    });
    expect(rows[0]).toMatchObject({ amount: 0n, skip: "not_paid", presenceEditedAfterPayment: true });
  });

  it("a linha marca a edição só de quem teve a presença editada depois do pagamento", () => {
    const rows = receipt([person({ discordUserId: "1", userId: "u-1" }), person({ discordUserId: "2", userId: "u-2", nick: "Outro" })], {
      credits: [credit({ userId: "u-1", discordUserId: "1" }), credit({ userId: "u-2", discordUserId: "2", nick: "Outro", amount: 40n })],
      editedAfterPayment: new Set(["2"]),
    });
    expect(Object.fromEntries(rows.map((r) => [r.key, r.presenceEditedAfterPayment]))).toEqual({ "1": false, "2": true });
  });

  it("o total é a soma dos lançamentos, e a ordem é quem recebeu primeiro", () => {
    const rows = receipt(
      [person({ discordUserId: "1", userId: "u-1", presenceMs: HOUR * 0.2 }), person({ discordUserId: "2", userId: "u-2", nick: "Cheio", presenceMs: HOUR })],
      { credits: [credit({ userId: "u-1", discordUserId: "1", nick: "Tanque", amount: 15n })] },
    );
    expect(rows.map((r) => [r.nick, r.amount, r.skip])).toEqual([
      ["Tanque", 15n, null],
      ["Cheio", 0n, "not_paid"],
    ]);
    expect(attendanceTotal(rows)).toBe(15n);
  });

  it("a prévia de evento não pago continua sem marcação de edição", () => {
    expect(attendanceRows([person()], input())[0]!.presenceEditedAfterPayment).toBe(false);
  });

  it("o papel do lançamento sai do memo, mesmo quando o nome do evento tem parênteses", () => {
    expect(attendanceRoleFromMemo(attendanceMemo("DG (2) de grupo", "Tank"))).toBe("Tank");
    expect(attendanceRoleFromMemo("Estorno qualquer")).toBeNull();
  });

  it("role com parênteses no nome sai inteira quando está entre as roles do evento", () => {
    const roles = ["main", "Tank", "Tank (main)"];
    expect(attendanceRoleFromMemo(attendanceMemo("DG", "Tank (main)"), roles)).toBe("Tank (main)");
    expect(attendanceRoleFromMemo(attendanceMemo("DG (2)", "Tank"), roles)).toBe("Tank");
    // Role renomeada depois do pagamento: vale o que o memo diz.
    expect(attendanceRoleFromMemo(attendanceMemo("DG", "Suporte"), roles)).toBe("Suporte");
    expect(attendanceRoleFromMemo(null, roles)).toBeNull();
  });
});
