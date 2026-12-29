import { expect, test, type Page } from "@playwright/test";
import { discordId, login, ORIGIN } from "./session";

/**
 * Ninguém aprova nem paga o próprio saque, exceto admin (SS7, TASK-116). A regra mora no servidor; a fila
 * e o diálogo só explicam por que o controle não responde. Os controles travados usam `aria-disabled`, e não
 * `disabled`: continuam focáveis, então quem usa teclado chega ao motivo pelo `aria-describedby`.
 *
 * Nick sufixado pelo id da rodada: a fila é global e desktop e mobile rodam em paralelo no mesmo banco.
 */
const rows = (page: Page) => page.getByRole("list", { name: "Pedidos de saque" }).getByRole("listitem");

const nickFor = (index: string): string => `Dono${discordId(index).slice(-10)}`;

const APPROVE_REASON = "Você não pode aprovar o próprio saque. Peça a outra pessoa da staff.";
const SETTLE_REASON = "Você não pode marcar como entregue o próprio saque. Peça a outra pessoa da staff.";
const PAID_REASON = "Você não pode registrar como pago o próprio saque. Abra sem marcar e peça a outra pessoa da staff para aprovar.";

/** Pede um saque pela API com a sessão da própria página. */
async function askOwnWithdrawal(page: Page, index: string, roles: ("staff" | "admin")[], amount: string) {
  const nick = nickFor(index);
  await login(page, index, nick, { roles, gameNick: nick, ledger: [{ amount: "2000000", kind: "split_payout", memo: "Loot split" }] });
  const res = await page.request.post("/api/me/withdrawals", { data: { amount }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(201);
  const { withdrawals } = (await res.json()) as { withdrawals: { id: string }[] };
  return { nick, id: withdrawals[0]!.id };
}

/** Membro comum com saldo, para o diálogo ter alguém de outra pessoa para escolher. */
async function otherMember(page: Page, index: string) {
  const nick = nickFor(index);
  await login(page, index, nick, { gameNick: nick, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  return nick;
}

const statusOf = async (page: Page, id: string) => ((await (await page.request.get(`/api/withdrawals/${id}`)).json()) as { status: string }).status;

test("staff vê o próprio pedido com aprovar travado, motivo escrito e foco alcançável; recusar segue livre", async ({ page }) => {
  const meu = await askOwnWithdrawal(page, "701", ["staff"], "300000");
  await page.goto("/staff/saques");

  const linha = rows(page).filter({ hasText: meu.nick });
  await expect(linha).toContainText(APPROVE_REASON);
  const aprovar = linha.getByRole("button", { name: "Aprovar saque" });
  await expect(aprovar).toHaveAttribute("aria-disabled", "true");
  // Teclado chega ao controle travado e ouve o motivo como descrição.
  await aprovar.focus();
  await expect(aprovar).toBeFocused();
  await expect(aprovar).toHaveAccessibleDescription(APPROVE_REASON);

  // Enter num controle travado não aprova: o onClick tem o bloqueio, não só a aparência.
  await page.keyboard.press("Enter");
  await expect(page.getByText("Saque aprovado")).toHaveCount(0);
  expect(await statusOf(page, meu.id)).toBe("pending");

  await expect(linha.getByRole("button", { name: "Recusar" })).toBeEnabled();

  // A API é a trava: mesmo sem a tela, o aprovar do próprio pedido leva 403 com a frase.
  const direto = await page.request.post(`/api/withdrawals/${meu.id}/approve`, { data: {}, headers: { Origin: ORIGIN } });
  expect(direto.status()).toBe(403);
  expect(((await direto.json()) as { message: string }).message).toBe(APPROVE_REASON);
});

test("outra pessoa aprova; o dono vê a entrega travada, nota só leitura e Enter sem efeito", async ({ page }) => {
  const meu = await askOwnWithdrawal(page, "702", ["staff"], "400000");

  // Outra pessoa da staff, na mesma página: o login troca a sessão. Aprovar é livre para ela.
  await login(page, "703", nickFor("703"), { roles: ["staff"], gameNick: nickFor("703") });
  await page.goto("/staff/saques");
  const paraAprovar = rows(page).filter({ hasText: meu.nick });
  await expect(paraAprovar.getByRole("button", { name: "Aprovar saque" })).toBeEnabled();
  await paraAprovar.getByRole("button", { name: "Aprovar saque" }).click();
  await expect(page.getByText("Saque aprovado")).toBeVisible();

  // De volta ao dono: quem aprovou foi outra pessoa, então a entrega é travada para ele.
  await login(page, "702", meu.nick, { roles: ["staff"] });
  await page.goto("/staff/saques");
  await page.getByRole("tab", { name: /A entregar/ }).click();
  const entrega = rows(page).filter({ hasText: meu.nick });
  await expect(entrega).toContainText("Aprovado, aguardando entrega");
  await expect(entrega).toContainText(SETTLE_REASON);
  const pagar = entrega.getByRole("button", { name: "Marcar como entregue" });
  await expect(pagar).toHaveAttribute("aria-disabled", "true");
  await expect(pagar).toHaveAccessibleDescription(SETTLE_REASON);
  const nota = entrega.getByLabel(`Nota da entrega do saque de ${meu.nick}`);
  await expect(nota).toHaveAttribute("readonly", "");
  await expect(nota).toHaveAccessibleDescription(SETTLE_REASON);

  // Enter no botão travado não entrega, e o servidor confirma que o saque segue aprovado.
  await pagar.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Marcado como entregue")).toHaveCount(0);
  expect(await statusOf(page, meu.id)).toBe("approved");

  // Admin não é travado nem no próprio saque: aprova e entrega o que pediu.
  const admin = await askOwnWithdrawal(page, "704", ["admin"], "500000");
  await page.goto("/staff/saques");
  const adminLinha = rows(page).filter({ hasText: admin.nick });
  await expect(adminLinha.getByRole("button", { name: "Aprovar saque" })).toBeEnabled();
  await expect(adminLinha).not.toContainText("Você não pode");
  await adminLinha.getByRole("button", { name: "Aprovar saque" }).click();
  await expect(page.getByText("Saque aprovado")).toBeVisible();
  await page.getByRole("tab", { name: /A entregar/ }).click();
  const adminEntrega = rows(page).filter({ hasText: admin.nick });
  await adminEntrega.getByLabel(`Nota da entrega do saque de ${admin.nick}`).fill("Transferi eu mesmo");
  await adminEntrega.getByRole("button", { name: "Marcar como entregue" }).click();
  await expect(page.getByText("Marcado como entregue")).toBeVisible();
});

test("abrir saque para si: 'já paguei' travado com nome exato, motivo na descrição e foco alcançável", async ({ page }) => {
  const nick = nickFor("705");
  await login(page, "705", nick, { roles: ["staff"], gameNick: nick, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  await page.goto("/staff/saques");
  await page.getByRole("button", { name: "Abrir saque por um membro" }).click();
  await page.getByLabel("Buscar membro").fill(nick);
  await page.getByRole("button", { name: new RegExp(nick) }).click();

  const pago = page.getByRole("checkbox", { name: "Já paguei no jogo", exact: true });
  await expect(pago).toHaveAttribute("aria-disabled", "true");
  await expect(pago).not.toBeChecked();
  await expect(pago).toHaveAccessibleDescription(new RegExp(PAID_REASON.replace(/[.]/g, "\\.")));
  await pago.focus();
  await expect(pago).toBeFocused();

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
  expect(((await direto.json()) as { message: string }).message).toBe(PAID_REASON);
});

test("'já paguei' zera ao trocar de membro: o POST sai com paidInGame false", async ({ page }) => {
  const eu = nickFor("706");
  await login(page, "706", eu, { roles: ["staff"], gameNick: eu, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  const outro = await otherMember(page, "707");
  // Volta para a staff: o login do outro membro trocou a sessão.
  await login(page, "706", eu, { roles: ["staff"], gameNick: eu });

  await page.goto("/staff/saques");
  await page.getByRole("button", { name: "Abrir saque por um membro" }).click();
  const pago = page.getByRole("checkbox", { name: "Já paguei no jogo", exact: true });

  // outro -> eu -> outro: marcado para o outro, e a cada troca volta a desmarcado.
  await page.getByLabel("Buscar membro").fill(outro);
  await page.getByRole("button", { name: new RegExp(outro) }).click();
  await pago.check();
  await expect(pago).toBeChecked();

  await page.getByRole("button", { name: "Trocar" }).click();
  await page.getByLabel("Buscar membro").fill(eu);
  await page.getByRole("button", { name: new RegExp(eu) }).click();
  await expect(pago).not.toBeChecked();
  await expect(pago).toHaveAttribute("aria-disabled", "true");

  await page.getByRole("button", { name: "Trocar" }).click();
  await page.getByLabel("Buscar membro").fill(outro);
  await page.getByRole("button", { name: new RegExp(outro) }).click();
  await expect(pago).not.toBeChecked();
  await expect(pago).toHaveAttribute("aria-disabled", "false");

  await page.getByRole("textbox", { name: "Valor" }).fill("100000");
  await page.getByLabel(/Motivo/).fill("pediu no chat e não usa o painel");
  const envio = page.waitForRequest((r) => r.url().endsWith("/api/withdrawals") && r.method() === "POST");
  await page.getByRole("button", { name: "Abrir saque" }).click();
  const body = (await envio).postDataJSON() as { userId: string; paidInGame: boolean };
  expect(body.paidInGame).toBe(false);
  await expect(page.getByText("Saque aberto")).toBeVisible();
});

test("admin pode escolher a si mesmo com 'já paguei no jogo' liberado", async ({ page }) => {
  const nick = nickFor("708");
  await login(page, "708", nick, { roles: ["admin"], gameNick: nick, ledger: [{ amount: "900000", kind: "split_payout", memo: "Loot split" }] });
  await page.goto("/staff/saques");
  await page.getByRole("button", { name: "Abrir saque por um membro" }).click();
  await page.getByLabel("Buscar membro").fill(nick);
  await page.getByRole("button", { name: new RegExp(nick) }).click();
  const pago = page.getByRole("checkbox", { name: "Já paguei no jogo", exact: true });
  await expect(pago).toHaveAttribute("aria-disabled", "false");
  await expect(pago).toBeEnabled();
});
