import { AbilityBuilder, createMongoAbility, subject as caslSubject, type ForcedSubject, type MongoAbility } from "@casl/ability";
import { CAPABILITY_BY_NAME } from "./capabilities.js";
import type { Role } from "./roles.js";

/**
 * Montagem das permissões, a mesma na API (guard), no bot e no painel (esconder/mostrar áreas,
 * TASK-010). Três fontes que se somam: a base do membro, as capacidades (`capabilities.ts`, vindas do
 * conjunto do papel ou concedidas à pessoa) e o acesso total do admin.
 */
export type Action =
  | "manage"
  | "read"
  | "create"
  | "update"
  | "delete"
  | "join"
  | "start"
  | "finish"
  | "cancel"
  /** Fechar o evento de vez depois de finalizado (TASK-044, Q26): nada mais é editável. */
  | "archive"
  | "distribute"
  | "approve"
  | "reject"
  | "settle"
  /** Banir e desbanir jogador (TASK-050): corta o acesso na hora, sem apagar a conta. */
  | "ban"
  /** Entregar o pedido da loja (`shop:fulfill`, F6-25). A entrega em si é a TASK-060. */
  | "fulfill"
  /** Estornar os lançamentos de uma indicação paga por engano (TASK-074). Estorno, nunca edição. */
  | "reverse"
  /**
   * Abrir um saque **no nome de outro membro** (TASK-083, SS3). Separado de `create` de propósito:
   * `create` todo membro tem, e é sobre o próprio saldo. `createFor` é a staff mexendo no saldo alheio,
   * então precisa ser uma permissão que o membro comum não tem de jeito nenhum.
   */
  | "createFor";

/** Campos de dono por tipo de recurso (condições das regras). */
interface SubjectFields {
  Wallet: { userId: string };
  Withdrawal: { userId: string };
  Event: { ownerId: string };
  EventTemplate: Record<never, never>;
  LootSplit: Record<never, never>;
  MemberRequest: { userId: string };
  UserRole: Record<never, never>;
  /** Banimento de um jogador (TASK-050). Subject próprio: banir não é "editar papel". */
  Ban: Record<never, never>;
  /**
   * Ficha do membro no painel (TASK-047): nick, tag de guilda, notas internas e a revalidação na API
   * do Albion. Subject separado de `UserRole` de propósito — `UserRole` é conceder e revogar papel, a
   * porta que cria outro admin, e continua só do admin.
   */
  MemberProfile: Record<never, never>;
  /**
   * Blacklist de pessoas (TASK-114.01, BL8). Subject próprio: a lista não é banimento nem ficha de membro, e
   * a permissão é de staff e admin. Quem lê a lista lê a nota interna (a leitura é `read` deste subject).
   */
  Blacklist: Record<never, never>;
  /** Item do catálogo da loja (TASK-059). Quem publica e precifica é `shop:manage` (F6-25). */
  ShopItem: Record<never, never>;
  /** Pedido da loja. O dono é quem comprou: o membro lê o próprio, a staff lê e entrega qualquer um. */
  ShopOrder: { userId: string };
  /**
   * Indicação declarada (TASK-074). Subject próprio porque ler quem indicou quem, e estornar um bônus
   * pago por engano, não é "editar ficha de membro" nem "mexer em papel" — é dinheiro.
   */
  Referral: Record<never, never>;
  /**
   * Registrar, na confirmação do split, prata já paga no jogo (SP5, PF10). Subject próprio para nenhum
   * `manage` de evento ou de split conceder junto. Perguntar por `canMarkPaidInGame`.
   */
  InGamePayment: Record<never, never>;
  /**
   * Extrato da guilda, com o saldo e o nome de todos (TASK-099, TASK-052.02 item 10). Subject próprio e não
   * `Wallet`: `withdrawals:open` lê carteira para mostrar o saldo de quem vai sacar, e não pode abrir o extrato inteiro.
   */
  GuildLedger: Record<never, never>;
  /**
   * Configurações de funcionamento (TASK-122): canais, cargos, categoria, emoji e região. Subject próprio e sem
   * capacidade que o conceda: só o `manage all` do admin alcança. Quem tem todas as capacidades recebe 403.
   */
  Settings: Record<never, never>;
}

export type SubjectType = keyof SubjectFields | "all";

type Subjects = { [K in keyof SubjectFields]: K | (ForcedSubject<K> & SubjectFields[K]) }[keyof SubjectFields] | "all";

export type AppAbility = MongoAbility<[Action, Subjects]>;

export interface AbilityUser {
  id: string;
  /** Papéis da pessoa. Só `member` e `admin` decidem por papel; `caller` e `staff` são marcas (TASK-052.02). */
  roles: readonly Role[];
  /**
   * Capacidades gravadas por pessoa (PF1). Obrigatório de propósito: quem chama tem de ler do banco, e o
   * compilador aponta cada chamada que esquecer. Nome desconhecido é ignorado (PF6). Sem papel, não vale nada.
   */
  capabilities: readonly string[];
}

export function defineAbilityFor(user: AbilityUser): AppAbility {
  const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);
  const roles = new Set(user.roles);
  const own = { userId: user.id };

  if (roles.size > 0) {
    // member: própria carteira, pedir e acompanhar os próprios saques (Q3), ver e entrar em eventos.
    can("read", "Wallet", own);
    can("create", "Withdrawal");
    can("read", "Withdrawal", own);
    can(["read", "join"], "Event");
    // Entrada/troca de nick (TASK-012, Q14/Q31): pede e acompanha só a própria solicitação.
    can("create", "MemberRequest");
    can("read", "MemberRequest", own);
    // Loja (TASK-059): qualquer membro vê o catálogo e compra; pedido, só o próprio.
    can("read", "ShopItem");
    can("create", "ShopOrder");
    can("read", "ShopOrder", own);
    // Desistir do próprio pedido (F6-24). Só vale enquanto ninguém da staff pegou — quem decide isso é a
    // regra da fila (`canOwnerCancelShopOrder`), dentro da transação; o CASL só diz "é seu pedido".
    can("cancel", "ShopOrder", own);
  }

  // Capacidade gravada só vale para quem tem papel (a base do membro, ou admin). Sem papel, nada.
  if (roles.size > 0) {
    for (const name of new Set(user.capabilities)) CAPABILITY_BY_NAME.get(name)?.grant(can, user.id);
  }

  if (roles.has("admin")) {
    // Admin gerencia tudo, inclusive papéis (TASK-011).
    can("manage", "all");
  }

  return build();
}

/** Marca um objeto com o tipo de subject pra checar condições (ex: dono do evento). */
export const asSubject = <K extends keyof SubjectFields>(type: K, record: SubjectFields[K]) => caslSubject(type, { ...record });

/**
 * Marcar como pago no jogo neste evento (SP5, PF10): a capacidade própria **sobre um evento que a
 * pessoa distribui** — quem só conduz os seus só marca nos seus.
 */
export const canMarkPaidInGame = (ability: AppAbility, ownerUserId: string): boolean =>
  ability.can("create", "InGamePayment") && ability.can("distribute", asSubject("Event", { ownerId: ownerUserId }));

/**
 * Gere qualquer evento, não só os que conduz (`events:manage`, e o admin). Quem só conduz os próprios
 * (`events:run`) não passa aqui. É a pergunta que decide se o caller pode adicionar pelo painel quem não
 * está na call do evento em andamento (TASK-093): cobrar a taxa de quem não pediu para entrar é coisa de staff.
 */
export const canManageAnyEvent = (ability: AppAbility): boolean => ability.can("manage", "Event");

/**
 * Enxerga as levas de **todos** os eventos (TASK-103): staff e admin, que distribuem sem condição de dono.
 * Caller só tem `distribute` no próprio evento, então pergunta com `ownerId` vazio e não casa.
 */
export const canSettleAnyEvent = (ability: AppAbility): boolean => ability.can("distribute", asSubject("Event", { ownerId: "" }));

/** Enxerga saque dos outros. A regra do membro é presa ao próprio `userId`, que nunca é vazio. */
export const canReadAnyWithdrawal = (ability: AppAbility): boolean => ability.can("read", asSubject("Withdrawal", { userId: "" }));

/** Extrato da guilda (TASK-099): quem lê qualquer carteira lê o extrato. `withdrawals:open` não basta (item 10). */
export const canReadGuildLedger = (ability: AppAbility): boolean => ability.can("read", "GuildLedger");

/**
 * Enxerga carteira dos outros, sem condição de dono (extrato geral da guilda, TASK-099). Mesmo modelo de
 * `canReadAnyWithdrawal`: a regra do membro e a do caller são presas ao próprio `userId`, então não casam
 * com `""`. `read Wallet` sozinho no decorator não basta — ele é verdadeiro para quem tem só a regra própria.
 */
export const canReadAnyWallet = (ability: AppAbility): boolean => ability.can("read", asSubject("Wallet", { userId: "" }));

/**
 * Fila de saques (AC7, TASK-052.03): quem aprova, recusa ou paga vê a fila. Cada botão pede a própria ação, então
 * quem só recusa não vê "Aprovar" e quem só paga não vê "Recusar".
 */
export const canSeeWithdrawalQueue = (ability: AppAbility): boolean =>
  ability.can("approve", "Withdrawal") || ability.can("reject", "Withdrawal") || ability.can("settle", "Withdrawal");

/**
 * Central de eventos (AC7, TASK-052.03): quem cria evento, ou divide o de qualquer pessoa. Quem só divide vê a
 * lista e as levas, mas não tem o botão de criar (esse pede `create Event`).
 */
export const canOpenEventCentral = (ability: AppAbility): boolean => ability.can("create", "Event") || canSettleAnyEvent(ability);
