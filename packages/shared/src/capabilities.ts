import type { AbilityBuilder } from "@casl/ability";
import type { AppAbility } from "./permissions.js";
import { SHOP_CAPABILITIES, type ShopCapability } from "./shop.js";

/**
 * Catálogo de capacidades (F7, doc-005 PF1 a PF11): tudo que vai além do básico do membro, uma
 * capacidade de cada vez. É a fonte única das regras que antes moravam nos blocos `caller` e `staff`.
 *
 * Três regras para mexer aqui:
 * - cada capacidade precisa servir sozinha (somada à base do membro): a tela que ela abre não pode
 *   depender de outra capacidade para funcionar. Quando depende de uma leitura de outra área (a lista de
 *   membros, por exemplo), declara em `requires`, e o PUT recusa a combinação sem ela. Nada de leitura
 *   escondida concedida por trás;
 * - nenhuma concede nada em `UserRole` (PF5: só o admin concede);
 * - `manage` casa com qualquer ação, inclusive as futuras. Permissão que precisa ficar de fora de um
 *   `manage` vai para um subject próprio (é o caso de `InGamePayment`).
 */

export const CAPABILITY_AREAS = {
  events: "Eventos",
  splits: "Loot split",
  withdrawals: "Carteiras e saques",
  members: "Membros",
  shop: "Loja",
  referrals: "Indicações",
} as const;

export type CapabilityArea = keyof typeof CAPABILITY_AREAS;

interface CapabilityDefinition {
  /** `dominio:acao` (PF6). É o que a TASK-052.02 grava no banco. */
  name: `${string}:${string}`;
  area: CapabilityArea;
  label: string;
  /** Frase do que a capacidade libera, para a tela Acessos. */
  help: string;
  /** Regras CASL concedidas. `userId` é quem recebe, para as regras com condição de dono. */
  grant: (can: AbilityBuilder<AppAbility>["can"], userId: string) => void;
  /**
   * Outras capacidades que a tela desta precisa para funcionar sozinha (ex.: a busca de membro usa a lista
   * de membros, que é `members:view`). Não concede nada: só o PUT recusa a combinação sem elas.
   */
  requires?: readonly `${string}:${string}`[];
}

/** Dá ao catálogo um tipo declarável sem perder os nomes literais. */
const catalog = <const N extends CapabilityDefinition["name"]>(...definitions: (CapabilityDefinition & { name: N })[]): readonly (CapabilityDefinition & { name: N })[] =>
  definitions;

export const CAPABILITIES = catalog(
  {
    name: "events:run",
    area: "events",
    label: "Conduzir os próprios eventos",
    help: "Cria eventos e, nos que são seus, edita, inicia, finaliza, cancela, arquiva, divide o loot e define e paga o prêmio em Buffunfa.",
    grant: (can, userId) => {
      // Só quem conduz cria evento (Q9); conduz e distribui os próprios (owner, Q21).
      can("create", "Event");
      can(["update", "start", "finish", "cancel", "archive", "distribute"], "Event", { ownerId: userId });
      can("read", ["EventTemplate", "LootSplit"]);
    },
  },
  {
    name: "events:manage",
    area: "events",
    label: "Gerir qualquer evento",
    help: "Cria eventos e conduz os de qualquer pessoa, inclusive trocar o dono, dividir o loot e definir e pagar o prêmio em Buffunfa.",
    grant: (can) => {
      can("manage", "Event");
      can("read", ["EventTemplate", "LootSplit"]);
    },
  },
  {
    name: "templates:manage",
    area: "events",
    label: "Gerir templates",
    help: "Cria, edita, importa e apaga os templates de evento.",
    grant: (can) => can("manage", "EventTemplate"),
  },
  {
    name: "splits:manage",
    area: "splits",
    label: "Dividir e estornar qualquer split",
    help: "Divide o loot de qualquer evento, estorna um split já confirmado e define e paga o prêmio em Buffunfa de qualquer evento.",
    grant: (can) => {
      can("distribute", "Event");
      can("manage", "LootSplit");
    },
  },
  {
    name: "splits:paid-in-game",
    area: "splits",
    label: "Marcar pago no jogo",
    help: "Ao confirmar um split que pode dividir, registra quem já recebeu a prata no jogo, sem passar pela fila de saques.",
    // Subject próprio (PF10): o `manage` de `LootSplit` e o de `Event` não podem carregar isto junto.
    // Sobre qual evento vale é o `distribute` quem diz — ver `canMarkPaidInGame`.
    grant: (can) => can("create", "InGamePayment"),
  },
  {
    name: "wallets:view",
    area: "withdrawals",
    label: "Ver carteiras",
    help: "Vê o saldo, o extrato da guilda e os saques de qualquer membro.",
    grant: (can) => can("read", ["Wallet", "Withdrawal", "GuildLedger"]),
  },
  {
    name: "withdrawals:approve",
    area: "withdrawals",
    label: "Aprovar saques",
    help: "Vê a fila e aprova um pedido de saque.",
    grant: (can) => can(["read", "approve"], "Withdrawal"),
  },
  {
    name: "withdrawals:reject",
    area: "withdrawals",
    label: "Recusar saques",
    help: "Vê a fila e recusa um pedido de saque.",
    grant: (can) => can(["read", "reject"], "Withdrawal"),
  },
  {
    name: "withdrawals:pay",
    area: "withdrawals",
    label: "Pagar saques",
    help: "Vê a fila e marca um saque aprovado como pago no jogo.",
    grant: (can) => can(["read", "settle"], "Withdrawal"),
  },
  {
    name: "withdrawals:open",
    area: "withdrawals",
    label: "Abrir saque para outro membro",
    help: "Vê o saldo de um membro e abre um saque no nome dele. Se o saque já for marcado como pago no jogo, também precisa de Pagar saques.",
    grant: (can) => {
      can("read", "Wallet");
      can(["read", "createFor"], "Withdrawal");
    },
    requires: ["members:view"],
  },
  {
    name: "requests:review",
    area: "members",
    label: "Analisar pedidos de nick",
    help: "Aprova ou recusa os pedidos de entrada e de troca de nick.",
    grant: (can) => can("manage", "MemberRequest"),
    requires: ["members:view"],
  },
  {
    name: "members:view",
    area: "members",
    label: "Ver membros",
    help: "Vê a lista de membros do painel e a ficha de cada um, com as notas internas.",
    grant: (can) => can("read", "MemberProfile"),
  },
  {
    name: "members:edit",
    area: "members",
    label: "Editar membros",
    help: "Edita nick e tag, escreve notas internas e revalida o personagem no Albion.",
    grant: (can) => can("manage", "MemberProfile"),
    requires: ["members:view"],
  },
  {
    name: "bans:manage",
    area: "members",
    label: "Banir membros",
    help: "Bane e desbane jogadores.",
    grant: (can) => can("ban", "Ban"),
    requires: ["members:view"],
  },
  {
    name: "blacklist:manage",
    area: "members",
    label: "Gerir a blacklist",
    help: "Vê, adiciona, edita e tira pessoas da blacklist. Tirar a entrada de um banimento só depois de desbanir.",
    grant: (can) => can("manage", "Blacklist"),
  },
  {
    name: "shop:manage" satisfies ShopCapability,
    area: "shop",
    label: "Gerir os itens da loja",
    help: "Publica, precifica, edita e despublica itens da loja.",
    grant: (can) => can(...SHOP_CAPABILITIES["shop:manage"]),
  },
  {
    name: "shop:fulfill" satisfies ShopCapability,
    area: "shop",
    label: "Atender pedidos da loja",
    help: "Vê os pedidos de todos, pega, entrega, recusa, cancela e estorna.",
    grant: (can) => {
      can(...SHOP_CAPABILITIES["shop:fulfill"]);
      // `cancel` é encerrar o pedido pelo membro depois de `claimed`, quando ele já não pode mais (F6-24).
      can(["read", "cancel"], "ShopOrder");
    },
  },
  {
    name: "referrals:view",
    area: "referrals",
    label: "Ver indicações",
    help: "Vê quem indicou quem e os bônus pagos.",
    grant: (can) => can("read", "Referral"),
    requires: ["members:view"],
  },
  {
    name: "referrals:reverse",
    area: "referrals",
    label: "Estornar indicações",
    help: "Vê as indicações e estorna um bônus pago por engano.",
    grant: (can) => can(["read", "reverse"], "Referral"),
    requires: ["members:view"],
  },
);

export type CapabilityName = (typeof CAPABILITIES)[number]["name"];

const LABEL_BY_NAME = new Map<string, string>(CAPABILITIES.map((c) => [c.name, c.label]));

/** Uma frase por requisito não atendido, com os rótulos do catálogo: `"Banir membros" precisa também de "Ver membros".` */
export function capabilityRequirementErrors(names: readonly string[]): string[] {
  const held = new Set(names);
  const errors: string[] = [];
  for (const c of CAPABILITIES) {
    if (!held.has(c.name) || !c.requires) continue;
    const missing = c.requires.filter((r) => !held.has(r));
    if (missing.length === 0) continue;
    const label = (name: string) => `"${LABEL_BY_NAME.get(name) ?? name}"`;
    errors.push(`${label(c.name)} precisa também de ${missing.map(label).join(" e ")}.`);
  }
  return errors;
}

/** O maior subconjunto de `names` que cumpre todos os `requires`: o que cai é o que depende de algo que saiu. */
export function closeRequirements(names: readonly string[]): string[] {
  let kept = [...new Set(names)];
  for (;;) {
    const held = new Set(kept);
    const next = kept.filter((name) => {
      const requires = CAPABILITY_BY_NAME.get(name)?.requires ?? [];
      return requires.every((r) => held.has(r));
    });
    if (next.length === kept.length) return next;
    kept = next;
  }
}

/** Por nome, para ler o que vem de fora. `Map` de propósito: `"toString"` num objeto acharia o protótipo. */
export const CAPABILITY_BY_NAME: ReadonlyMap<string, CapabilityDefinition> = new Map(CAPABILITIES.map((c) => [c.name, c]));

/**
 * Conjuntos prontos (PF3). Hoje servem para duas coisas: a migração (0041) copia estes nomes para cada
 * caller e staff, e marcar o conjunto na tela Papéis concede e tira as capacidades dele. Quem decide
 * acesso é a capacidade gravada por pessoa, nunca o papel (TASK-052.02).
 */
export const CAPABILITY_SETS = {
  caller: ["events:run", "splits:paid-in-game"],
  staff: [
    "events:manage",
    "templates:manage",
    "splits:manage",
    "splits:paid-in-game",
    "wallets:view",
    "withdrawals:approve",
    "withdrawals:reject",
    "withdrawals:pay",
    "withdrawals:open",
    "requests:review",
    "members:view",
    "members:edit",
    "bans:manage",
    "blacklist:manage",
    "shop:manage",
    "shop:fulfill",
    "referrals:view",
    "referrals:reverse",
  ],
} as const satisfies Record<string, readonly CapabilityName[]>;
