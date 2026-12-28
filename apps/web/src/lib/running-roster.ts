import { asSubject, formatAmount, type AppAbility, type EventDto, type EventSignupDto } from "@albion-hub/shared";
import type { RoleView } from "./events";

/**
 * Regras da lista de inscritos com o evento em andamento (TASK-093, parte 2). Função pura: a tela só
 * desenha o que sai daqui, e o teste cobre as regras sem navegador.
 */

/**
 * Texto do diálogo de adicionar quando quem está logado só conduz os próprios eventos (TASK-093): a busca
 * só acha quem está na call agora. Staff e admin seguem com a busca de sempre.
 */
export const CALL_ONLY_HINT = "Só aparece quem está na call do evento agora. Para adicionar outra pessoa, chame a staff.";

/** Estado vazio da busca: para o caller, a mesma explicação da dica; para a staff, o texto de sempre. */
export const addSearchEmptyText = (callOnly: boolean): string =>
  callOnly ? "Ninguém na call com esse nome agora. Para adicionar outra pessoa, chame a staff." : "Ninguém encontrado com esse nome. Quem já está inscrito não aparece aqui.";

/** O que o caller faz com uma pessoa da lista em andamento. `add` é quem não estava inscrito. */
export type RunningAction = "change_role" | "accept" | "add" | "remove";

/** Um destino possível para quem está na lista. `own` marca a role onde a pessoa já está na espera. */
export interface RunningTarget {
  slotId: string;
  name: string;
  full: boolean;
  own: boolean;
}

/** Só o dono do evento e a staff mexem na lista, e só com o evento em andamento (espelha o servidor). */
export const canEditRunningRoster = (event: EventDto, ability: AppAbility): boolean =>
  event.status === "running" && ability.can("update", asSubject("Event", { ownerId: event.ownerUserId }));

/**
 * Destinos de uma pessoa. Confirmado troca só para as **outras** roles: mandar para a própria seria um
 * clique sem efeito. Quem está na espera vê todas, e a própria role vem primeiro, porque é ali que ela
 * estava esperando (a vaga dela é o caminho mais comum de aceite).
 */
export function runningTargets(signup: Pick<EventSignupDto, "status" | "slotId">, roles: readonly RoleView[]): RunningTarget[] {
  const waiting = signup.status === "waitlist";
  const targets = roles
    .filter((role) => waiting || role.slotId !== signup.slotId)
    .map((role) => ({ slotId: role.slotId, name: role.name, full: role.full, own: role.slotId === signup.slotId }));
  return waiting ? [...targets.filter((t) => t.own), ...targets.filter((t) => !t.own)] : targets;
}

/**
 * Precisa de confirmação antes de mandar? Tirar do evento sempre confirma. Trocar de role nunca confirma
 * (não cobra nada, e a presença continua). Dar vaga e adicionar só confirmam quando cobram taxa, e a tela
 * avisa o valor antes de cobrar.
 */
export function needsConfirmation(action: RunningAction, charges: boolean): boolean {
  if (action === "remove") return true;
  if (action === "change_role") return false;
  return charges;
}

/** Valor da taxa no texto da tela, como o resto do painel escreve: `30 BUF`. */
export const feeAmount = (fee: bigint): string => formatAmount(fee, "buffunfa");

/** Título do diálogo de cobrança: diz quanto sai de quem e quando a presença começa. */
export const chargeTitle = (nick: string, fee: bigint): string => `Isso cobra ${feeAmount(fee)} de ${nick}. A presença conta a partir de agora.`;

/** Botão que confirma a cobrança: o valor aparece de novo no clique, para ninguém cobrar sem ler. */
export const chargeButtonLabel = (fee: bigint): string => `Cobrar ${feeAmount(fee)} e dar a vaga`;

/**
 * Frases do diálogo de tirar alguém. Não entra no rateio nem recebe Buffunfa de presença (o pagamento
 * só conta quem está inscrito). A taxa só é citada quando o evento tem taxa **e** a pessoa estava
 * confirmada: quem está na espera já teve a taxa devolvida no início (F6-42).
 */
export function removeLines(input: { confirmed: boolean; fee: bigint }): string[] {
  const lines = ["Não entra na divisão do loot nem recebe Buffunfa de presença."];
  if (input.confirmed && input.fee > 0n) lines.push("A taxa paga não é devolvida.");
  lines.push("Ninguém sobe da espera no lugar dela.");
  lines.push("Se voltar, a presença recomeça na volta.");
  return lines;
}

/**
 * Faixa da espera com o evento em andamento. Com taxa, avisa que ela voltou no início e que dar vaga
 * cobra de novo. Sem taxa, não se fala de taxa nenhuma: só que ninguém sobe sozinho.
 */
export const waitlistBand = (hasFee: boolean): string =>
  hasFee ? "A taxa foi devolvida no início. Dar vaga cobra de novo." : "Ninguém sobe sozinho depois do início. Escolha quem entra.";

/** Rótulo da cobrança na busca de quem adicionar: o valor que sai, ou a frase de que não sai nada. */
export const addFeeLabel = (chargesOnAdd: boolean, fee: bigint): string => (chargesOnAdd ? `Cobra ${feeAmount(fee)}` : "Sem taxa");

/** "Trocar de role" só existe se há outra role para a pessoa ir; sem ela, o título seria um cabeçalho sem item. */
export const hasChangeTargets = (targets: readonly RunningTarget[]): boolean => targets.length > 0;

/**
 * Termo da busca de quem adicionar: aparado, 2 a 64 caracteres (o mesmo limite do servidor). `null`
 * quando ainda não dá para buscar: a tela mostra "digite pelo menos duas letras" em vez de pedir à API.
 */
export function searchTerm(raw: string): string | null {
  const term = raw.trim();
  return term.length >= 2 && term.length <= 64 ? term : null;
}

/** Só existe a ação "Dar vaga" para quem tem taxa de fato; o texto de cobrança depende disso. */
export const hasFee = (fee: bigint): boolean => fee > 0n;

/** Todas as roles lotadas: a busca de quem adicionar não tem para onde ir, e a tela manda abrir vaga. */
export const allRolesFull = (roles: readonly RoleView[]): boolean => roles.length > 0 && roles.every((role) => role.full);
