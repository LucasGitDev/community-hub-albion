import { CAPABILITY_SETS } from "@albion-hub/shared";
import { canManageAnyEvent, defineAbilityFor, type EventDto, type EventStatus } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import type { RoleView } from "./events";
import { addFeeLabel, addSearchEmptyText, allRolesFull, CALL_ONLY_HINT, canEditRunningRoster, chargeButtonLabel, chargeTitle, feeAmount, hasChangeTargets, needsConfirmation, removeLines, runningTargets, searchTerm, waitlistBand } from "./running-roster";

/** Capacidades que os conjuntos caller e staff davam antes (TASK-052.02): o teste monta a pessoa com elas. */
const capsOf = (roles: readonly string[]): string[] => roles.flatMap((r) => (r === "caller" || r === "staff" ? [...CAPABILITY_SETS[r]] : []));

const CALLER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const event = (status: EventStatus, entryFee = "0"): EventDto =>
  ({
    id: "e1",
    code: "AB12",
    name: "DG das 21h",
    status,
    ownerUserId: CALLER,
    entryFee,
    roles: [],
    totalSlots: 3,
  }) as unknown as EventDto;

const role = (slotId: string, name: string, full: boolean): RoleView => ({
  slotId,
  name,
  description: null,
  slots: 2,
  confirmed: full ? 2 : 0,
  waitlist: 0,
  free: full ? 0 : 2,
  full,
  buffunfaValue: 0n,
  mine: null,
  myPosition: 0,
});

const ability = (roles: ("member" | "caller" | "staff")[], id = CALLER) => defineAbilityFor({ id, roles, capabilities: capsOf(roles) });

describe("canEditRunningRoster", () => {
  it("dono e staff editam a lista só com o evento em andamento", () => {
    expect(canEditRunningRoster(event("running"), ability(["caller"]))).toBe(true);
    expect(canEditRunningRoster(event("running"), ability(["staff"], OTHER))).toBe(true);
  });

  it("membro comum não edita, nem com o evento em andamento", () => {
    expect(canEditRunningRoster(event("running"), ability(["member"], OTHER))).toBe(false);
  });

  it("qualquer outro estado não abre a lista em andamento, mesmo para o dono", () => {
    for (const status of ["draft", "open", "closed", "finished", "cancelled", "archived"] as EventStatus[]) {
      expect(canEditRunningRoster(event(status), ability(["caller"]))).toBe(false);
    }
  });
});

describe("runningTargets", () => {
  const roles = [role("tank", "Tank", true), role("healer", "Healer", false), role("dps", "DPS", false)];

  it("confirmado troca só para as outras roles, nunca para a própria", () => {
    const targets = runningTargets({ status: "confirmed", slotId: "healer" }, roles);
    expect(targets.map((t) => t.name)).toEqual(["Tank", "DPS"]);
    expect(targets.every((t) => !t.own)).toBe(true);
  });

  it("quem está na espera vê todas as roles, com a própria primeiro", () => {
    const targets = runningTargets({ status: "waitlist", slotId: "dps" }, roles);
    expect(targets.map((t) => t.name)).toEqual(["DPS", "Tank", "Healer"]);
    expect(targets[0]!.own).toBe(true);
  });

  it("lotada continua na lista, marcada como cheia, para aparecer desabilitada", () => {
    const targets = runningTargets({ status: "waitlist", slotId: "healer" }, roles);
    expect(targets.find((t) => t.slotId === "tank")).toMatchObject({ full: true });
    expect(targets.find((t) => t.slotId === "dps")).toMatchObject({ full: false });
  });
});

describe("needsConfirmation", () => {
  it("tirar do evento confirma sempre, cobre taxa ou não", () => {
    expect(needsConfirmation("remove", false)).toBe(true);
    expect(needsConfirmation("remove", true)).toBe(true);
  });

  it("trocar de role nunca confirma, mesmo que a pessoa tivesse taxa", () => {
    expect(needsConfirmation("change_role", false)).toBe(false);
    expect(needsConfirmation("change_role", true)).toBe(false);
  });

  it("dar vaga e adicionar confirmam só quando cobram taxa", () => {
    expect(needsConfirmation("accept", false)).toBe(false);
    expect(needsConfirmation("accept", true)).toBe(true);
    expect(needsConfirmation("add", false)).toBe(false);
    expect(needsConfirmation("add", true)).toBe(true);
  });
});

describe("textos de cobrança e saída", () => {
  it("diálogo de cobrança diz o valor, quem paga e quando a presença começa", () => {
    expect(feeAmount(30n)).toBe("30 BUF");
    expect(chargeTitle("Tank01", 30n)).toBe("Isso cobra 30 BUF de Tank01. A presença conta a partir de agora.");
    expect(chargeButtonLabel(30n)).toBe("Cobrar 30 BUF e dar a vaga");
  });

  it("confirmado com taxa avisa que a taxa não volta; sem taxa, não fala de taxa", () => {
    expect(removeLines({ confirmed: true, fee: 30n })).toContain("A taxa paga não é devolvida.");
    expect(removeLines({ confirmed: true, fee: 0n }).join(" ")).not.toMatch(/taxa/);
  });

  it("quem está na espera não tem taxa para perder, então o aviso não aparece", () => {
    expect(removeLines({ confirmed: false, fee: 30n }).join(" ")).not.toMatch(/taxa paga/);
  });

  it("toda saída diz que ninguém subiu da espera e que a presença recomeça na volta", () => {
    for (const lines of [removeLines({ confirmed: true, fee: 0n }), removeLines({ confirmed: false, fee: 0n })]) {
      expect(lines).toContain("Ninguém sobe da espera no lugar dela.");
      expect(lines).toContain("Se voltar, a presença recomeça na volta.");
    }
  });

  it("não repete o 'Sai da lista': o título do diálogo já diz que a pessoa sai", () => {
    expect(removeLines({ confirmed: true, fee: 30n }).join(" ")).not.toMatch(/Sai da lista/);
  });

  it("faixa da espera: com taxa fala da devolução e da nova cobrança; sem taxa, não cita taxa", () => {
    expect(waitlistBand(true)).toBe("A taxa foi devolvida no início. Dar vaga cobra de novo.");
    expect(waitlistBand(false)).toBe("Ninguém sobe sozinho depois do início. Escolha quem entra.");
    expect(waitlistBand(false)).not.toMatch(/taxa/);
  });

  it("busca: quem cobra mostra o valor; quem não cobra diz que não tem taxa", () => {
    expect(addFeeLabel(true, 30n)).toBe("Cobra 30 BUF");
    expect(addFeeLabel(false, 30n)).toBe("Sem taxa");
  });

  it("'Trocar de role' só aparece com outra role para ir", () => {
    expect(hasChangeTargets([])).toBe(false);
    expect(hasChangeTargets([{ slotId: "a", name: "Healer", full: false, own: false }])).toBe(true);
  });
});

describe("searchTerm", () => {
  it("só busca com 2 a 64 caracteres depois de aparar", () => {
    expect(searchTerm("")).toBeNull();
    expect(searchTerm("a")).toBeNull();
    expect(searchTerm("   a   ")).toBeNull();
    expect(searchTerm("  ab  ")).toBe("ab");
    expect(searchTerm("x".repeat(64))).toBe("x".repeat(64));
    expect(searchTerm("x".repeat(65))).toBeNull();
  });
});

describe("allRolesFull", () => {
  it("sem roles não é 'todas lotadas', e uma vaga livre basta para não ser", () => {
    expect(allRolesFull([])).toBe(false);
    expect(allRolesFull([role("a", "A", true), role("b", "B", false)])).toBe(false);
    expect(allRolesFull([role("a", "A", true), role("b", "B", true)])).toBe(true);
  });
});

describe("adicionar pessoa: quem só conduz só acha quem está na call (TASK-093)", () => {
  it("o caller recebe a dica da call e o vazio com a mesma explicação", () => {
    expect(CALL_ONLY_HINT).toBe("Só aparece quem está na call do evento agora. Para adicionar outra pessoa, chame a staff.");
    expect(addSearchEmptyText(true)).toBe("Ninguém na call com esse nome agora. Para adicionar outra pessoa, chame a staff.");
  });

  it("staff e admin seguem com o texto de sempre", () => {
    expect(addSearchEmptyText(false)).toBe("Ninguém encontrado com esse nome. Quem já está inscrito não aparece aqui.");
  });

  it("a tela decide callOnly pela permissão: caller só não é staff; caller que é staff não é só caller", () => {
    expect(!canManageAnyEvent(defineAbilityFor({ id: CALLER, roles: ["member", "caller"], capabilities: capsOf(["member", "caller"]) }))).toBe(true);
    expect(!canManageAnyEvent(defineAbilityFor({ id: CALLER, roles: ["member", "caller", "staff"], capabilities: capsOf(["member", "caller", "staff"]) }))).toBe(false);
    expect(!canManageAnyEvent(defineAbilityFor({ id: OTHER, roles: ["member", "admin"], capabilities: capsOf(["member", "admin"]) }))).toBe(false);
  });
});
