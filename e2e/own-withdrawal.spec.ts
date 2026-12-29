import { expect, test, type Page } from "@playwright/test";
import { discordId, login, ORIGIN } from "./session";

/**
 * Ninguém aprova nem paga o próprio saque, exceto admin (SS7, TASK-116). A regra mora no servidor; a fila
 * e o diálogo só explicam por que o botão não responde, antes do clique e para leitor de tela.
 *
 * Nick sufixado pelo id da rodada: a fila é global e desktop e mobile rodam em paralelo no mesmo banco.
 */
const rows = (page: Page) => page.getByRole("list", { name: "Pedidos de saque" }).getByRole("listitem");

const nickFor = (index: string): string => `Dono${discordId(index).slice(-10)}`;

/** Membro com saldo que já pede um saque pela API, com a sessão da própria página. */
async function askOwnWithdrawal(page: Page, index: string, roles: ("staff" | "admin")[], amount: string) {
  const nick = nickFor(index);
  await login(page, index, nick, { roles, gameNick: nick, ledger: [{ amount: "2000000", kind: "split_payout", memo: "Loot split" }] });
  const res = await page.request.post("/api/me/withdrawals", { data: { amount }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(201);
  const { withdrawals } = (await res.json()) as { withdrawals: { id: string }[] };
  return { nick, id: withdrawals[0]!.id };
}

test("staff vê o próprio pedido com aprovar desligado e o motivo escrito; recusar segue livre", async ({ page }) => {
  const meu = await askOwnWithdrawal(page, "701", ["staff"], "300000");
  await page.goto("/staff/saques");

  const linha = rows(page).filter({ hasText: meu.nick });
  await expect(linha).toContainText("ninguém aprova o próprio saque, exceto admin");
  const aprovar = linha.getByRole("button", { name: "Aprovar saque" });
  await expect(aprovar).toBeDisabled();
  // Leitor de tela lê o motivo como descrição do botão, não só quem enxerga a tela.
  await expect(aprovar).toHaveAccessibleDescription(/ninguém aprova o próprio saque, exceto admin/);
  await expect(linha.getByRole("button", { name: "Recusar" })).toBeEnabled();

  // A API é a trava: mesmo sem a tela, o aprovar do próprio pedido leva 403 com a frase.
  const direto = await page.request.post(`/api/withdrawals/${meu.id}/approve`, { data: {}, headers: { Origin: ORIGIN } });
  expect(direto.status()).toBe(403);
  expect(((await direto.json()) as { message: string }).message).toContain("Outra pessoa da staff precisa aprovar");
});

test("outra pessoa da staff aprova; o dono vê o pagamento travado com o motivo, e admin nunca é travado", async ({ page }) => {
  const meu = await askOwnWithdrawal(page, "702", ["staff"], "400000");

  // Outra pessoa da staff, na mesma página: o login troca a sessão. Aprovar é livre para ela.
  await login(page, "703", nickFor("703"), { roles: ["staff"], gameNick: nickFor("703") });
  await page.goto("/staff/saques");
  const paraAprovar = rows(page).filter({ hasText: meu.nick });
  await expect(paraAprovar.getByRole("button", { name: "Aprovar saque" })).toBeEnabled();
  await paraAprovar.getByRole("button", { name: "Aprovar saque" }).click();
  await expect(page.getByText("Saque aprovado")).toBeVisible();

  // De volta ao dono: quem aprovou foi outra pessoa, então o pagamento é travado para ele.
  await login(page, "702", meu.nick, { roles: ["staff"] });
  await page.goto("/staff/saques");
  await page.getByRole("tab", { name: /A entregar/ }).click();
  const entrega = rows(page).filter({ hasText: meu.nick });
  await expect(entrega).toContainText("Aprovado, aguardando entrega");
  await expect(entrega).toContainText("ninguém marca como pago o próprio saque, exceto admin");
  await expect(entrega.getByRole("button", { name: "Marcar como entregue" })).toBeDisabled();
  await expect(entrega.getByLabel(`Nota da entrega do saque de ${meu.nick}`)).toBeDisabled();

  // Admin não é travado nem no próprio saque: aprova e entrega o que pediu.
  const admin = await askOwnWithdrawal(page, "704", ["admin"], "500000");
  await page.goto("/staff/saques");
  const adminLinha = rows(page).filter({ hasText: admin.nick });
  await expect(adminLinha.getByRole("button", { name: "Aprovar saque" })).toBeEnabled();
  await expect(adminLinha).not.toContainText("exceto admin");
  await adminLinha.getByRole("button", { name: "Aprovar saque" }).click();
  await expect(page.getByText("Saque aprovado")).toBeVisible();
  await page.getByRole("tab", { name: /A entregar/ }).click();
  const adminEntrega = rows(page).filter({ hasText: admin.nick });
  await adminEntrega.getByLabel(`Nota da entrega do saque de ${admin.nick}`).fill("Transferi eu mesmo");
  await adminEntrega.getByRole("button", { name: "Marcar como entregue" }).click();
  await expect(page.getByText("Marcado como entregue")).toBeVisible();
});

test("abrir saque para si: 'já paguei no jogo' desligado com o motivo; admin escolhe livremente", async ({ page }) => {
  const nick = nickFor("705");
  await login(page, "705", nick, { roles: ["staff"], gameNick: nick, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  await page.goto("/staff/saques");
  await page.getByRole("button", { name: "Abrir saque por um membro" }).click();
  await page.getByLabel("Buscar membro").fill(nick);
  await page.getByRole("button", { name: new RegExp(nick) }).click();

  const pago = page.getByRole("checkbox", { name: /Já paguei no jogo/ });
  await expect(pago).toBeDisabled();
  await expect(pago).not.toBeChecked();
  await expect(pago).toHaveAccessibleDescription(/ninguém registra como pago um saque para si mesmo, exceto admin/);

  await page.getByRole("textbox", { name: "Valor" }).fill("300000");
  await page.getByLabel(/Motivo/).fill("pediu no jogo e não usa o painel");
  await page.getByRole("button", { name: "Abrir saque" }).click();
  await expect(page.getByText("Saque aberto")).toBeVisible();

  // O atalho que a tela travou também leva 403 na API, com o id real de quem está logado.
  const eu = (await (await page.request.get("/api/auth/me")).json()) as { user: { id: string } };
  const direto = await page.request.post("/api/withdrawals", {
    data: { userId: eu.user.id, amount: "1000", reason: "paguei", paidInGame: true },
    headers: { Origin: ORIGIN },
  });
  expect(direto.status()).toBe(403);
  expect(((await direto.json()) as { message: string }).message).toContain("registrar o pagamento deste saque");
});

test("admin pode escolher a si mesmo com 'já paguei no jogo' liberado", async ({ page }) => {
  const nick = nickFor("706");
  await login(page, "706", nick, { roles: ["admin"], gameNick: nick, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  await page.goto("/staff/saques");
  await page.getByRole("button", { name: "Abrir saque por um membro" }).click();
  await page.getByLabel("Buscar membro").fill(nick);
  await page.getByRole("button", { name: new RegExp(nick) }).click();
  await expect(page.getByRole("checkbox", { name: /Já paguei no jogo/ })).toBeEnabled();
});
