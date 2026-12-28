import { expect, test, type Locator, type Page } from "@playwright/test";
import { login, ORIGIN, snap } from "./session";

/**
 * Desfazer o "pago no jogo" (TASK-097): o caller confirma a leva, vê quem recebeu, a staff desfaz de uma
 * pessoa e depois do resto, e quem não recebeu volta a ter saldo para pedir saque — também com o evento
 * arquivado.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");

const post = async (page: Page, url: string, data: object = {}) => {
  const res = await page.request.post(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};

const put = async (page: Page, url: string, data: object) => {
  const res = await page.request.put(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
};

/** A 390px, nada do que está dentro do alvo pode passar da largura visível (nem rolar para o lado). */
async function expectFits(page: Page, target: Locator) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await target.evaluate((root) =>
    [root, ...Array.from(root.querySelectorAll("*"))]
      .filter((el) => el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName} ${el.scrollWidth}>${el.clientWidth}`),
  );
  const box = (await target.boundingBox())!;
  const spill = await target.evaluate(
    (root, right) => Array.from(root.querySelectorAll("*")).filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().right > right + 1).map((el) => `${el.tagName} ${el.textContent}`),
    box.x + box.width,
  );
  expect([overflow, spill]).toEqual([[], []]);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.setViewportSize(before);
}

async function openAcerto(page: Page, eventName: string) {
  await page.goto("/staff/eventos");
  const list = page.getByRole("region", { name: "Eventos", exact: true });
  await list.getByRole("button", { name: new RegExp(eventName) }).click();
  const panel = page.getByRole("region", { name: eventName });
  await panel.getByRole("tab", { name: "Acerto" }).click();
  return panel.getByRole("region", { name: "Loot split" });
}

test("confirmar, ver quem recebeu, desfazer e pedir saque (TASK-097)", async ({ page }) => {
  test.setTimeout(180_000);
  const run = `${tag()}u${Date.now().toString(36)}`;
  const eventName = `Desfazer ${run}`;
  const [staff, caller, ana, bia] = [`staffUd${run}`, `callerUd${run}`, `anaUd${run}NomeBemComprido`, `biaUd${run}`];
  const as = {
    staff: () => login(page, "971", staff, { roles: ["staff"] }),
    caller: () => login(page, "972", caller, { roles: ["caller"] }),
    ana: () => login(page, "973", ana),
    bia: () => login(page, "974", bia),
  };

  await as.staff();
  const { roles } = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const template = await post(page, "/api/event-templates", {
    name: `Modelo ${run}`,
    description: null,
    minPartySize: 1,
    maxPartySize: 3,
    active: true,
    roles: [{ roleId: roles.find((r) => r.name === "Tank")!.id, slots: 3, buffunfaMin: 0, buffunfaMax: 0 }],
  });

  await as.caller();
  const event = await post(page, "/api/events", { templateId: template.id, name: eventName });
  await post(page, `/api/events/${event.id}/transitions/open`);
  const members: string[] = [];
  for (const member of [as.ana, as.bia, as.caller]) {
    members.push(await member());
    await post(page, `/api/events/${event.id}/signups`, { slotId: event.roles[0].id });
  }
  await post(page, `/api/events/${event.id}/transitions/start`);
  await post(page, `/api/events/${event.id}/transitions/finish`);
  await put(page, `/api/events/${event.id}/presence`, { entries: members.map((discordUserId) => ({ discordUserId, presenceBp: 10_000 })) });
  await put(page, `/api/events/${event.id}/fee`, { fee: { type: "percent", value: "1000" } });
  await post(page, `/api/events/${event.id}/splits`, { totalSilver: "10000000" });

  // AC#9: quantas pessoas e quanta prata, e desmarcar tudo de uma vez.
  let split = await openAcerto(page, eventName);
  // Em 390px o diálogo abre no topo, com o título na tela. Enter logo ao abrir não lança prata: o diálogo segue aberto e a leva continua rascunho.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await split.getByRole("button", { name: "Confirmar e creditar" }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByRole("heading", { name: "Confirmar a divisão?" })).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(confirm).toBeVisible();
  const draft = (await (await page.request.get(`/api/events/${event.id}/splits`)).json()) as { splits: { status: string }[] };
  expect(draft.splits.map((s) => s.status)).toEqual(["draft"]);
  await confirm.getByRole("button", { name: "Voltar" }).click();
  await expect(confirm).toBeHidden();
  await page.setViewportSize(desktop);
  await split.getByRole("button", { name: "Confirmar e creditar" }).click();
  await expect(confirm.getByText("3 pessoas e 10.000.000 de prata vão ser registradas como já pagas.")).toBeVisible();
  // Com taxa de 10% e nick longo sem espaço, nada do diálogo sai para os lados no celular.
  await expectFits(page, confirm);
  await snap(page, `desfazer-confirmacao-${tag()}`);
  await confirm.getByRole("button", { name: "Desmarcar todas" }).click();
  for (const box of await confirm.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
  await expect(confirm.getByText("1 pessoa e 1.000.000 de prata vão ser registradas como já pagas.")).toBeVisible();
  await confirm.getByRole("button", { name: "Marcar todas" }).click();
  // Enquanto envia, o botão diz que está enviando e não aceita outro clique.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/confirm", async (route) => {
    await held;
    await route.continue();
  });
  await confirm.getByRole("button", { name: "Confirmar e creditar" }).click();
  await expect(confirm.getByRole("button", { name: "Confirmando…" })).toBeDisabled();
  await snap(page, `desfazer-enviando-${tag()}`);
  release();
  await expect(page.getByText("Split confirmado").first()).toBeVisible();

  // AC#1 e AC#8: o caller vê quem recebeu, sem caixa nem botão; a API recusa o desfazer dele.
  const who = split.getByRole("region", { name: "Quem recebeu na leva 1" });
  await expect(who.getByText("pago no jogo", { exact: true })).toHaveCount(4);
  await expect(who.getByText(`marcado por ${caller}`, { exact: false }).first()).toBeVisible();
  await expect(who.getByRole("checkbox")).toHaveCount(0);
  await expect(who.getByRole("button", { name: /Desfazer/ })).toHaveCount(0);
  await expectFits(page, who);
  await snap(page, `desfazer-caller-${tag()}`);
  const { splits } = (await (await page.request.get(`/api/events/${event.id}/splits`)).json()) as { splits: { id: string; ownerCut: { payment: { withdrawalId: string } } }[] };
  const refused = await page.request.post(`/api/events/${event.id}/splits/${splits[0]!.id}/paid-in-game/reversals`, {
    headers: { Origin: ORIGIN },
    data: { withdrawalIds: [splits[0]!.ownerCut.payment.withdrawalId], reason: "sou o caller" },
  });
  expect(refused.status()).toBe(403);

  // AC#2 e AC#7: a staff desfaz uma pessoa, com o evento já arquivado.
  await post(page, `/api/events/${event.id}/transitions/archive`);
  await as.staff();
  split = await openAcerto(page, eventName);
  const staffView = split.getByRole("region", { name: "Quem recebeu na leva 1" });
  const undoButton = staffView.getByRole("button", { name: /Desfazer pago no jogo/ });
  await expect(undoButton).toBeDisabled();
  await staffView.getByRole("checkbox", { name: `Selecionar ${ana}` }).check();
  await undoButton.click();
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: "Desfazer e devolver" });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("Motivo (obrigatório)").fill("não recebeu no banco");
  await expectFits(page, dialog);
  await snap(page, `desfazer-dialogo-${tag()}`);
  await submit.click();
  await expect(page.getByText("Pago no jogo desfeito", { exact: true }).first()).toBeVisible();
  await expect(staffView.getByText("desfeito, na carteira")).toHaveCount(1);
  await expect(staffView.getByText("não recebeu no banco", { exact: false })).toBeVisible();
  await snap(page, `desfazer-parcial-${tag()}`);

  // Todas as que sobraram, incluindo a taxa e a sobra (AC#2, AC#6).
  await staffView.getByRole("checkbox", { name: "Selecionar todos os pagos" }).check();
  await staffView.getByRole("button", { name: "Desfazer pago no jogo (3)" }).click();
  await page.getByRole("dialog").getByLabel("Motivo (obrigatório)").fill("leva marcada por engano");
  await page.getByRole("dialog").getByRole("button", { name: "Desfazer e devolver" }).click();
  await expect(staffView.getByText("desfeito, na carteira")).toHaveCount(4);
  await expect(undoButton).toHaveCount(0);
  await snap(page, `desfazer-todas-${tag()}`);

  // AC#5: na fila da staff o desfeito não conta como entregue; fica na aba própria.
  await page.goto("/staff/saques");
  await page.getByRole("tab", { name: /Desfeitos/ }).click();
  await expect(page.getByRole("list", { name: "Pedidos de saque" }).getByText(ana)).toBeVisible();
  await expect(page.getByRole("list", { name: "Pedidos de saque" }).getByText("Pago no jogo na divisão", { exact: false })).toHaveCount(0);
  await snap(page, `desfazer-fila-${tag()}`);
  await page.getByRole("tab", { name: /Entregues/ }).click();
  await expect(page.getByRole("main").getByText(ana)).toHaveCount(0);

  // AC#5: a pessoa não vê mais o saque como pago e pede saque do valor.
  await as.ana();
  await page.goto("/saques");
  await expect(page.getByText("Desfeito", { exact: true })).toBeVisible();
  await expect(page.getByText("Entregue", { exact: true })).toHaveCount(0);
  await expect(page.getByText("não recebeu no banco", { exact: false })).toBeVisible();
  await snap(page, `desfazer-saques-${tag()}`);
  await page.goto("/carteira");
  await expect(page.getByText("Pagamento no jogo desfeito: não recebeu no banco").first()).toBeVisible();
  await snap(page, `desfazer-extrato-${tag()}`);
  await post(page, "/api/me/withdrawals", { amount: "2999700" });
});
