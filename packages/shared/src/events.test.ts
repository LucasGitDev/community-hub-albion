import { describe, expect, it } from "vitest";
import {
  ALLOWED_EVENT_TRANSITIONS,
  EVENT_STATUSES,
  EVENT_TRANSITIONS,
  EVENT_CANCEL_REASON_MAX,
  EVENT_TRANSITION_NAMES,
  EVENT_ARCHIVED_EDIT_ERROR,
  TERMINAL_EVENT_STATUSES,
  canCancel,
  eventUpdateSchema,
  eventScheduleSchema,
  eventReopenSchema,
  formatBrasilia,
  reopenError,
  scheduleEditable,
  scheduleFrozenError,
  canTransition,
  eventCancelSchema,
  eventCancelledText,
  eventCreateSchema,
  eventEditBlocked,
  eventStatusLabel,
  eventTransferOwnerSchema,
  isEventTransition,
  parseEventListQuery,
  transitionError,
  type EventStatus,
} from "./events.js";

/** Tabela-verdade escrita à mão: o teste não pode derivar do mapa que está testando. */
const VALID = new Set<`${EventStatus}->${EventStatus}`>([
  "draft->open",
  "draft->cancelled",
  "open->closed",
  "open->running",
  "open->cancelled",
  "closed->running",
  "closed->cancelled",
  "running->finished",
  "running->cancelled",
  "finished->archived",
]);

describe("máquina de estados do evento (TASK-021, Q26)", () => {
  it("cobre todos os 49 pares de estados: só as 10 arestas da tabela são permitidas", () => {
    const allowed: string[] = [];
    for (const from of EVENT_STATUSES)
      for (const to of EVENT_STATUSES) {
        const pair = `${from}->${to}` as const;
        expect(canTransition(from, to), pair).toBe(VALID.has(pair));
        if (canTransition(from, to)) allowed.push(pair);
      }
    expect(allowed).toHaveLength(10);
    expect(EVENT_STATUSES.length ** 2).toBe(49);
  });

  it("nenhum estado transita para si mesmo", () => {
    for (const status of EVENT_STATUSES) expect(canTransition(status, status), status).toBe(false);
  });

  it("cancelled e archived são finais: nada sai deles (Q26 revisada, TASK-044 AC#1)", () => {
    expect(TERMINAL_EVENT_STATUSES).toEqual(["cancelled", "archived"]);
    for (const status of TERMINAL_EVENT_STATUSES) {
      expect(ALLOWED_EVENT_TRANSITIONS[status]).toEqual([]);
      for (const to of EVENT_STATUSES) expect(canTransition(status, to)).toBe(false);
    }
  });

  it("cancelled é alcançável só de draft, open, closed e running (Q26)", () => {
    const cancellable: EventStatus[] = ["draft", "open", "closed", "running"];
    for (const status of EVENT_STATUSES) expect(canCancel(status), status).toBe(cancellable.includes(status));
  });

  it("evento finalizado não pode ser cancelado, e a mensagem do 409 diz por quê (TASK-025 AC#3)", () => {
    expect(canCancel("finished")).toBe(false);
    expect(canTransition("finished", "cancelled")).toBe(false);
    expect(transitionError("finished", "cancelled")).toBe("O evento está finalizado e não pode ir para cancelado. Daqui só dá para ir para: arquivado.");
    // Cancelar duas vezes também não: cancelado é terminal.
    expect(canCancel("cancelled")).toBe(false);
  });

  it("finished vai só para archived; archived não vai para lugar nenhum (TASK-044 AC#1)", () => {
    expect(ALLOWED_EVENT_TRANSITIONS.finished).toEqual(["archived"]);
    expect(ALLOWED_EVENT_TRANSITIONS.archived).toEqual([]);
    expect(canTransition("finished", "archived")).toBe(true);
    for (const to of EVENT_STATUSES) expect(canTransition("archived", to), `archived->${to}`).toBe(false);
    expect(transitionError("archived", "finished")).toBe("O evento está arquivado e não pode ir para finalizado. Esse é um estado final.");
  });

  it("cancelled não vai para archived: cancelado já é um fim e não tem split para fechar (TASK-044)", () => {
    expect(canTransition("cancelled", "archived")).toBe(false);
    expect(transitionError("cancelled", "archived")).toBe("O evento está cancelado e não pode ir para arquivado. Esse é um estado final.");
  });

  it("só archived bloqueia edição; finished ainda aceita dados, taxa e splits (Q26 revisada, AC#2)", () => {
    for (const status of EVENT_STATUSES) expect(eventEditBlocked(status), status).toBe(status === "archived" ? EVENT_ARCHIVED_EDIT_ERROR : null);
    expect(EVENT_ARCHIVED_EDIT_ERROR).toBe("Evento arquivado não pode mais ser editado.");
  });

  it("start com inscrição aberta é válido: open→running sem passar por closed (Q26, start fecha)", () => {
    expect(canTransition("open", "running")).toBe(true);
    expect(canTransition("closed", "running")).toBe(true);
  });

  it("não há volta: nenhuma aresta anda para trás na ordem draft→open→closed→running→finished", () => {
    const order = ["draft", "open", "closed", "running", "finished", "archived"] as const;
    for (const [i, from] of order.entries())
      for (const to of ALLOWED_EVENT_TRANSITIONS[from]) {
        if (to === "cancelled") continue;
        expect(order.indexOf(to as (typeof order)[number]), `${from}->${to}`).toBeGreaterThan(i);
      }
  });

  it("ações da API mapeiam para estados e são reconhecidas", () => {
    expect(EVENT_TRANSITIONS).toEqual({ open: "open", close: "closed", start: "running", finish: "finished", cancel: "cancelled", archive: "archived" });
    expect(EVENT_TRANSITION_NAMES).toEqual(["open", "close", "start", "finish", "cancel", "archive"]);
    for (const name of EVENT_TRANSITION_NAMES) expect(isEventTransition(name)).toBe(true);
    expect(isEventTransition("destroy")).toBe(false);
    expect(isEventTransition("toString")).toBe(false);
  });

  it("erro PT-BR diz o estado atual e as saídas possíveis", () => {
    expect(transitionError("draft", "running")).toBe("O evento está rascunho e não pode ir para em andamento. Daqui só dá para ir para: com inscrições abertas, cancelado.");
    expect(transitionError("finished", "cancelled")).toBe("O evento está finalizado e não pode ir para cancelado. Daqui só dá para ir para: arquivado.");
    expect(transitionError("archived", "running")).toBe("O evento está arquivado e não pode ir para em andamento. Esse é um estado final.");
    for (const status of EVENT_STATUSES) expect(eventStatusLabel(status)).toBeTruthy();
  });
});

describe("schemas de evento (TASK-021)", () => {
  const base = { templateId: "11111111-1111-4111-8111-111111111111", name: "  Roads 10h  " };

  it("aceita criação mínima e limpa espaços; horários ausentes viram null", () => {
    const parsed = eventCreateSchema.parse(base);
    expect(parsed).toMatchObject({ name: "Roads 10h", description: null, startsAt: null, signupsCloseAt: null });
  });

  it("converte horários ISO em Date", () => {
    const parsed = eventCreateSchema.parse({ ...base, startsAt: "2026-10-01T22:00:00.000Z", signupsCloseAt: "2026-10-01T21:30:00.000Z", description: "Roads de ouro" });
    expect(parsed.startsAt).toEqual(new Date("2026-10-01T22:00:00.000Z"));
    expect(parsed.signupsCloseAt).toEqual(new Date("2026-10-01T21:30:00.000Z"));
    expect(parsed.description).toBe("Roads de ouro");
  });

  it("recusa inscrição fechando depois do início", () => {
    const result = eventCreateSchema.safeParse({ ...base, startsAt: "2026-10-01T22:00:00.000Z", signupsCloseAt: "2026-10-01T23:00:00.000Z" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("As inscrições precisam fechar até o início do evento.");
  });

  it("recusa template inválido, nome vazio e data sem sentido", () => {
    expect(eventCreateSchema.safeParse({ ...base, templateId: "x" }).error?.issues[0]?.message).toBe("Template inválido.");
    expect(eventCreateSchema.safeParse({ ...base, name: "   " }).error?.issues[0]?.message).toBe("Digite o nome do evento.");
    expect(eventCreateSchema.safeParse({ ...base, startsAt: "amanhã" }).error?.issues[0]?.message).toBe("O horário de início precisa ser uma data e hora válidas.");
  });

  it("transferência exige uuid do novo owner", () => {
    expect(eventTransferOwnerSchema.safeParse({ ownerUserId: "22222222-2222-4222-8222-222222222222" }).success).toBe(true);
    expect(eventTransferOwnerSchema.safeParse({ ownerUserId: "eu" }).error?.issues[0]?.message).toBe("Novo owner inválido.");
  });

  it("motivo do cancelamento é opcional, limpa espaços e para nos 300 caracteres (TASK-025)", () => {
    expect(eventCancelSchema.parse({})).toEqual({ reason: null });
    expect(eventCancelSchema.parse({ reason: null })).toEqual({ reason: null });
    expect(eventCancelSchema.parse({ reason: "   " })).toEqual({ reason: null });
    expect(eventCancelSchema.parse({ reason: "  não fechou grupo  " })).toEqual({ reason: "não fechou grupo" });
    expect(eventCancelSchema.safeParse({ reason: "x".repeat(EVENT_CANCEL_REASON_MAX) }).success).toBe(true);
    expect(eventCancelSchema.safeParse({ reason: "x".repeat(EVENT_CANCEL_REASON_MAX + 1) }).error?.issues[0]?.message).toBe(
      "O motivo tem no máximo 300 caracteres.",
    );
  });

  it("aviso de cancelamento cita o motivo quando existe (Q26)", () => {
    expect(eventCancelledText("não fechou grupo")).toBe("Evento cancelado: não fechou grupo.");
    // Motivo que já termina em pontuação não ganha um ponto extra.
    expect(eventCancelledText("não fechou grupo!")).toBe("Evento cancelado: não fechou grupo!");
    expect(eventCancelledText(null)).toBe("Evento cancelado pelo caller.");
    expect(eventCancelledText(undefined)).toBe("Evento cancelado pelo caller.");
  });

  it("filtros da listagem aceitam status repetido e recusam valor desconhecido", () => {
    expect(parseEventListQuery({ status: "open" })).toEqual({ ok: true, filters: { status: ["open"] } });
    expect(parseEventListQuery({ status: ["open", "closed"] })).toEqual({ ok: true, filters: { status: ["open", "closed"] } });
    expect(parseEventListQuery({})).toEqual({ ok: true, filters: {} });
    expect(parseEventListQuery({ status: "aberto" }).ok).toBe(false);
    expect(parseEventListQuery({ ownerUserId: "eu" })).toEqual({ ok: false, error: "Owner inválido." });
  });
});

describe("eventUpdateSchema (TASK-029, AC#2: corrigir os dados do evento no acerto)", () => {
  it("aceita nome novo com descrição opcional, normalizando vazio para null", () => {
    expect(eventUpdateSchema.parse({ name: "  Roads das 21h  ", description: "" })).toEqual({ name: "Roads das 21h", description: null });
    expect(eventUpdateSchema.parse({ name: "Roads", description: " ponto em Martlock " })).toEqual({ name: "Roads", description: "ponto em Martlock" });
    expect(eventUpdateSchema.parse({ name: "Roads" }).description).toBeNull();
  });

  it("recusa nome vazio: o evento sem nome some da lista de quem precisa acertar", () => {
    expect(eventUpdateSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
  });
});

describe("eventScheduleSchema e eventReopenSchema (TASK-094, ME7)", () => {
  it("cada horário é ausente (não mexe), null (limpa) ou ISO (troca), e vira Date", () => {
    expect(eventScheduleSchema.parse({ startsAt: "2030-05-01T20:00:00-03:00" })).toEqual({ startsAt: new Date("2030-05-01T23:00:00.000Z") });
    expect(eventScheduleSchema.parse({ signupsCloseAt: null })).toEqual({ signupsCloseAt: null });
    const both = eventScheduleSchema.parse({ startsAt: null, signupsCloseAt: "2030-05-01T19:00:00-03:00" });
    expect(both).toEqual({ startsAt: null, signupsCloseAt: new Date("2030-05-01T22:00:00.000Z") });
    // Ausente não vira chave: o serviço distingue "não mexe" de "limpa" pela presença da chave.
    expect("startsAt" in eventScheduleSchema.parse({ signupsCloseAt: null })).toBe(false);
  });

  it("corpo vazio é recusado: a edição precisa dizer o que muda", () => {
    expect(eventScheduleSchema.safeParse({}).error?.issues[0]?.message).toBe("Informe o horário de início ou o fechamento das inscrições.");
  });

  it("data inválida tem a frase do campo", () => {
    expect(eventScheduleSchema.safeParse({ startsAt: "amanhã" }).error?.issues[0]?.message).toBe("O horário de início precisa ser uma data e hora válidas.");
    expect(eventScheduleSchema.safeParse({ signupsCloseAt: "ontem" }).error?.issues[0]?.message).toBe("O fechamento das inscrições precisa ser uma data e hora válidas.");
  });

  it("fechamento depois do início é recusado quando os dois vêm, com a mesma frase da criação", () => {
    const parsed = eventScheduleSchema.safeParse({ startsAt: "2030-05-01T20:00:00-03:00", signupsCloseAt: "2030-05-01T21:00:00-03:00" });
    expect(parsed.error?.issues[0]?.message).toBe("As inscrições precisam fechar até o início do evento.");
    // Fechar exatamente no início é aceito, como na criação.
    expect(eventScheduleSchema.safeParse({ startsAt: "2030-05-01T20:00:00-03:00", signupsCloseAt: "2030-05-01T20:00:00-03:00" }).success).toBe(true);
  });

  it("com só um campo a ordem não é conferida aqui: o banco confere com o outro valor gravado", () => {
    expect(eventScheduleSchema.safeParse({ signupsCloseAt: "2030-05-01T21:00:00-03:00" }).success).toBe(true);
  });

  it("reabertura aceita corpo vazio e a mesma tri-estado de horário", () => {
    expect(eventReopenSchema.parse({})).toEqual({});
    expect(eventReopenSchema.parse({ signupsCloseAt: null })).toEqual({ signupsCloseAt: null });
  });

  it("formata horário em Brasília, sem depender do fuso do processo", () => {
    // 23:00 UTC é 20:00 em Brasília (UTC-3, sem horário de verão desde 2019).
    expect(formatBrasilia(new Date("2030-05-01T23:00:00.000Z"))).toBe("01/05/2030 20:00");
    // Meia-noite em Brasília cai em 00:00, não em 24:00.
    expect(formatBrasilia(new Date("2030-05-02T03:00:00.000Z"))).toBe("02/05/2030 00:00");
  });

  it("estado que aceita mudança de horário e estado que reabre dizem isso na frase", () => {
    expect(scheduleEditable("draft")).toBe(true);
    expect(scheduleEditable("open")).toBe(true);
    expect(scheduleEditable("closed")).toBe(true);
    for (const status of ["running", "finished", "cancelled", "archived"] as const) expect(scheduleEditable(status)).toBe(false);
    expect(scheduleFrozenError("running")).toBe("O evento está em andamento: o horário só muda até o evento começar.");
    expect(reopenError("open")).toBe("O evento está com inscrições abertas: só dá para reabrir inscrições fechadas.");
    expect(reopenError("draft")).toBe("O evento está rascunho: só dá para reabrir inscrições fechadas.");
  });
});
