import { formatAmount } from "@albion-hub/shared";
import type { EmbedView } from "./embed-view.js";
import { escapeMarkdown } from "./timeline.js";

/**
 * Avisos no privado ao dono de um saque ou pedido da loja (TASK-109, decisões 1 e 2 do doc-005 da task).
 *
 * `MEMBER_NOTIFIER` é a porta: os serviços chamam `notify` **depois do commit** e seguem. O envio, a fila e
 * a checagem de destinatário (banido, fora da guilda, preferência desligada) moram no serviço de avisos. Aqui
 * ficam só os fatos da operação e o texto que o membro lê: curto, PT-BR, sem nota interna e sem quem decidiu.
 */
export const MEMBER_NOTIFIER = Symbol("MEMBER_NOTIFIER");

export type MemberNotice =
  | { kind: "withdrawal_opened"; userId: string; amount: bigint; paid: boolean; reason: string | null }
  | { kind: "withdrawal_approved"; userId: string; amount: bigint }
  | { kind: "withdrawal_rejected"; userId: string; amount: bigint; reason: string | null }
  | { kind: "withdrawal_settled"; userId: string; amount: bigint }
  | { kind: "shop_claimed"; userId: string; itemName: string; price: bigint }
  | { kind: "shop_delivered"; userId: string; itemName: string; price: bigint }
  | { kind: "shop_rejected"; userId: string; itemName: string; price: bigint; reason: string | null }
  | { kind: "shop_cancelled"; userId: string; itemName: string; price: bigint; reason: string | null }
  | { kind: "shop_refunded"; userId: string; itemName: string; price: bigint; reason: string | null };

export interface MemberNotifier {
  /** Enfileira o aviso. Nunca lança e nunca espera o Discord: quem chama segue a vida (mesmo contrato da timeline). */
  notify(notice: MemberNotice): void;
}

/** Limite do Discord para o campo de valor do embed; o motivo vem cortado, nunca recusa a mensagem. */
const REASON_MAX = 1000;
const FOOTER = "Para desligar estes avisos: Meu perfil, em Avisos no privado.";
const COLOR_WITHDRAWAL = 0x5865f2;
const COLOR_SHOP = 0xe67e22;

/** Texto livre do membro ou da staff: escapado e cortado. Nunca vira formatação nem menção. */
function text(value: string): string {
  const clean = escapeMarkdown(value.trim());
  return clean.length <= REASON_MAX ? clean : `${clean.slice(0, REASON_MAX - 1)}…`;
}

function link(panelUrl: string | null, path: string, label: string): string {
  return panelUrl ? `${label}: ${panelUrl.replace(/\/+$/, "")}${path}` : `${label}: pelo painel do albion-hub`;
}

interface Built {
  title: string;
  lines: string[];
  fields: { name: string; value: string }[];
  color: number;
  link: string;
}

/**
 * Monta o embed de um aviso. `panelUrl` é o `PUBLIC_URL` (pode ser null em teste: o texto diz "pelo painel").
 * Cada aviso tem um parágrafo, os campos (valor com moeda, motivo quando houver) e o link de onde o membro vê
 * a coisa. Só o motivo que o membro deve ler entra: a nota de quem pagou ou aprovou não entra.
 */
export function buildMemberNoticeView(notice: MemberNotice, panelUrl: string | null): EmbedView {
  const built = describe(notice, panelUrl);
  return {
    title: built.title,
    description: [...built.lines, built.link, FOOTER].join("\n"),
    color: built.color,
    fields: built.fields.map((f) => ({ name: f.name, value: f.value, inline: true })),
    buttons: [],
  };
}

/** Prata não tem sufixo na tela do painel; numa DM ou num aviso solto, a palavra fica para não confundir com Buffunfa. */
function silver(amount: bigint): string {
  return `${formatAmount(amount, "silver")} prata`;
}

function buffunfa(amount: bigint): string {
  return formatAmount(amount, "buffunfa");
}

function describe(notice: MemberNotice, panelUrl: string | null): Built {
  const withdrawalLink = link(panelUrl, "/saques", "Meus saques");
  const shopLink = link(panelUrl, "/loja", "Loja");
  switch (notice.kind) {
    case "withdrawal_opened":
      return {
        title: notice.paid ? "Saque aberto e já pago no jogo" : "Saque aberto para você",
        lines: [
          notice.paid ? "A staff registrou um saque no seu nome e ele já consta como pago no jogo." : "A staff abriu um saque no seu nome. Ele entra na fila como qualquer outro.",
        ],
        fields: [
          { name: "Valor", value: silver(notice.amount) },
          ...(notice.reason ? [{ name: "Motivo", value: text(notice.reason) }] : []),
        ],
        color: COLOR_WITHDRAWAL,
        link: withdrawalLink,
      };
    case "withdrawal_approved":
      return {
        title: "Saque aprovado",
        lines: ["Seu saque foi aprovado. A entrega no jogo vem em seguida."],
        fields: [{ name: "Valor", value: silver(notice.amount) }],
        color: COLOR_WITHDRAWAL,
        link: withdrawalLink,
      };
    case "withdrawal_rejected":
      return {
        title: "Saque recusado",
        lines: ["Seu saque foi recusado. O valor voltou a ficar disponível na sua conta."],
        fields: [
          { name: "Valor", value: silver(notice.amount) },
          { name: "Motivo", value: notice.reason ? text(notice.reason) : "não informado" },
        ],
        color: COLOR_WITHDRAWAL,
        link: withdrawalLink,
      };
    case "withdrawal_settled":
      return {
        title: "Saque pago no jogo",
        lines: ["Seu saque foi pago no jogo."],
        fields: [{ name: "Valor", value: silver(notice.amount) }],
        color: COLOR_WITHDRAWAL,
        link: withdrawalLink,
      };
    case "shop_claimed":
      return {
        title: "Pedido pego pela staff",
        lines: [`A staff pegou o seu pedido de ${text(notice.itemName)} e vai entregar em breve.`],
        fields: [{ name: "Preço", value: buffunfa(notice.price) }],
        color: COLOR_SHOP,
        link: shopLink,
      };
    case "shop_delivered":
      return {
        title: "Pedido entregue",
        lines: [`Seu pedido de ${text(notice.itemName)} foi entregue.`],
        fields: [{ name: "Preço", value: buffunfa(notice.price) }],
        color: COLOR_SHOP,
        link: shopLink,
      };
    case "shop_rejected":
      return {
        title: "Pedido recusado",
        lines: [`Seu pedido de ${text(notice.itemName)} foi recusado. A Buffunfa voltou ao seu saldo.`],
        fields: [
          { name: "Preço", value: buffunfa(notice.price) },
          { name: "Motivo", value: notice.reason ? text(notice.reason) : "não informado" },
        ],
        color: COLOR_SHOP,
        link: shopLink,
      };
    case "shop_cancelled":
      return {
        title: "Pedido cancelado pela staff",
        lines: [`A staff cancelou o seu pedido de ${text(notice.itemName)}. A Buffunfa voltou ao seu saldo.`],
        fields: [
          { name: "Preço", value: buffunfa(notice.price) },
          { name: "Motivo", value: notice.reason ? text(notice.reason) : "não informado" },
        ],
        color: COLOR_SHOP,
        link: shopLink,
      };
    case "shop_refunded":
      return {
        title: "Compra estornada",
        lines: [`A compra de ${text(notice.itemName)} foi estornada. A Buffunfa voltou ao seu saldo.`],
        fields: [
          { name: "Preço", value: buffunfa(notice.price) },
          { name: "Motivo", value: notice.reason ? text(notice.reason) : "não informado" },
        ],
        color: COLOR_SHOP,
        link: shopLink,
      };
  }
}
