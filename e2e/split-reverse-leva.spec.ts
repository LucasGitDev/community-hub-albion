import { expect, test, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";
import { login, ORIGIN, snap } from "./session";

/**
 * Estornar a leva inteira pelo painel (TASK-098): a staff vê quem pagou no jogo, quem ficou na carteira e
 * quem já sacou, e a prévia avisa quem fica devendo. Confirma, a leva aparece estornada com quem, quando e
 * por quê, os saldos batem com a prévia, e dá para confirmar uma leva nova no mesmo evento.
 *
 * Screenshots: com `E2E_SHOTS_DIR` definido, o diálogo e a leva estornada são salvos ali (1440 no desktop, 390
 * no celular). Sem a variável, só vão para o relatório do Playwright.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const shotsDir = process.env.E2E_SHOTS_DIR;

const post = async (page: Page, url: string, data: object = {}) => {
  const res = await page.request.post(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
};

const put = async (page: Page, url: string, data: object) => {
  const res = await page.request.put(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
};

/** Saldo de prata de quem está logado (a rota da carteira devolve o saldo da própria conta). */
const silverBalance = async (page: Page): Promise<bigint> => {
  const res = await page.request.get("/api/me/withdrawals");
  expect(res.ok()).toBe(true);
  return BigInt(((await res.json()) as { balance: { balance: string } }).balance.balance);
};

/**
 * Espera as animações da página (abertura do diálogo incluída) acabarem, para a foto não sair translúcida. Pergunta
 * pelo estado, e não por `finished`: se a janela muda de tamanho no meio da abertura, essa promessa nunca resolve.
 * Animação infinita (spinner, skeleton) nunca acaba e fica de fora.
 */
const settle = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity).length))
    .toBe(0);

/**
 * Tira foto no tamanho pedido (1440 ou 390) e guarda no diretório de screenshots, se houver. Por padrão só a área
 * visível; `fullPage` fica para a leva estornada, que não tem overlay.
 */
async function shot(page: Page, name: string, width: number, { fullPage = false } = {}) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width, height: 900 });
  await settle(page);
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}-${width}.png`), fullPage });
  await page.setViewportSize(before);
}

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
    (root, right) =>
      Array.from(root.querySelectorAll("*"))
        .filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().right > right + 1)
        .map((el) => `${el.tagName} ${el.textContent}`),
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

test("staff estorna a leva: paga no jogo, carteira e quem já sacou; aviso de quem fica devendo; leva nova depois (TASK-098)", async ({ page }) => {
  test.setTimeout(240_000);
  const run = `${tag()}r${Date.now().toString(36)}`;
  const eventName = `Estorno ${run}`;
  const [staff, caller, ana, bia] = [`staffRv${run}`, `callerRv${run}`, `anaRv${run}`, `biaRv${run}`];
  const cida = `cidaRv${run}NomeBemComprido`;
  const as = {
    staff: () => login(page, "981", staff, { roles: ["staff"] }),
    caller: () => login(page, "982", caller, { roles: ["caller"] }),
    ana: () => login(page, "983", ana),
    bia: () => login(page, "984", bia),
    cida: () => login(page, "985", cida),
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
  for (const member of [as.ana, as.bia, as.cida]) {
    members.push(await member());
    await post(page, `/api/events/${event.id}/signups`, { slotId: event.roles[0].id });
  }
  await as.caller();
  await post(page, `/api/events/${event.id}/transitions/start`);
  await post(page, `/api/events/${event.id}/transitions/finish`);
  await put(page, `/api/events/${event.id}/presence`, { entries: members.map((discordUserId) => ({ discordUserId, presenceBp: 10_000 })) });
  await put(page, `/api/events/${event.id}/fee`, { fee: { type: "percent", value: "0" } });
  await post(page, `/api/events/${event.id}/splits`, { totalSilver: "3000000" });
  const draft = (await (await page.request.get(`/api/events/${event.id}/splits`)).json()) as {
    splits: { id: string; lines: { id: string; discordUserId: string }[] }[];
  };
  const anaId = members[0]!;
  const lineOf = (discordId: string) => draft.splits[0]!.lines.find((l) => l.discordUserId === discordId)!.id;

  // Leva 1 confirmada: a Ana foi paga no jogo; a Bia ficou na carteira; a Cida vai sacar logo depois.
  await as.caller();
  await post(page, `/api/events/${event.id}/splits/${draft.splits[0]!.id}/confirm`, { paidInGameLineIds: [lineOf(anaId!)] });

  await as.cida();
  const saldoCida = await silverBalance(page);
  const pedido = await post(page, "/api/me/withdrawals", { amount: saldoCida.toString() });
  await as.staff();
  const saqueId = (pedido as { withdrawals: { id: string; status: string }[] }).withdrawals.find((w) => w.status === "pending")!.id;
  await post(page, `/api/withdrawals/${saqueId}/approve`);
  await post(page, `/api/withdrawals/${saqueId}/settle`, { note: "entregue na call" });

  // Antes do estorno: Ana e Cida a zero, Bia com a prata na carteira.
  await as.ana();
  expect(await silverBalance(page)).toBe(0n);
  await as.cida();
  expect(await silverBalance(page)).toBe(0n);
  await as.bia();
  const saldoBia = await silverBalance(page);
  expect(saldoBia).toBeGreaterThan(0n);
  // A Bia pede a prata toda da leva e o pedido fica na fila (pending): reserva, mas nada saiu da carteira ainda.
  await post(page, "/api/me/withdrawals", { amount: saldoBia.toString() });

  // A staff abre o acerto e estorna pelo painel. A prévia mostra cada um, e a Cida aparece como devedora.
  await as.staff();
  const split = await openAcerto(page, eventName);
  await expect(split.getByRole("region", { name: "Quem recebeu na leva 1" })).toBeVisible();
  // Quem estorna sem ver carteiras (TASK-052.02): a API manda o saldo como null. Sem coluna de saldo, com aviso do risco.
  await page.route("**/reversal-preview", async (route) => {
    const preview = (await (await route.fetch()).json()) as { people: object[] };
    const people = preview.people.map((p) => ({ ...p, balanceSilver: null, balanceAfterSilver: null, pendingWithdrawalSilver: null }));
    await route.fulfill({ json: { ...preview, people } });
  });
  await split.getByRole("button", { name: "Estornar leva inteira" }).click();
  const blind = page.getByRole("dialog");
  await expect(blind.getByText("3 pessoas")).toBeVisible();
  await expect(blind.getByRole("note")).toHaveCount(1);
  await expect(blind.getByRole("note")).toContainText("Você não vê o saldo destas pessoas");
  await expect(blind.getByText("saldo depois")).toHaveCount(0);
  await expectFits(page, blind);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await shot(page, `estorno-sem-saldo-${theme}-${tag()}`, 1440);
    await shot(page, `estorno-sem-saldo-${theme}-${tag()}`, 390);
  }
  await blind.getByRole("button", { name: "Voltar" }).click();
  await expect(blind).toHaveCount(0);
  await page.unroute("**/reversal-preview");

  // A prévia falha na primeira vez: aparece o erro com "Tentar de novo", e nada é estornado nem liberado.
  let previewHits = 0;
  await page.route("**/reversal-preview", async (route) => {
    previewHits += 1;
    if (previewHits === 1) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Prévia indisponível de propósito" }) });
      return;
    }
    await route.continue();
  });
  await split.getByRole("button", { name: "Estornar leva inteira" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Estornar a leva 1 inteira?" })).toBeVisible();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  // Sem prévia não há o que confirmar: o botão de estornar segue desligado.
  await expect(dialog.getByRole("button", { name: "Estornar leva" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByText("Calculando quem perde o quê…")).toBeHidden();
  expect(previewHits).toBe(2);
  await expect(dialog.getByText("3 pessoas")).toBeVisible();
  // Resumo: o líquido que sai das carteiras (3.000.000 menos 1.000.200 que volta do pago no jogo) é o número principal.
  await expect(dialog.locator("p", { hasText: "perdem" })).toContainText("1.999.800");
  await expect(dialog.getByText("Leva de 3.000.000; 1.000.200 tinham sido pagos no jogo e também são desfeitos.")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  // Quem fica devendo (Cida já sacou tudo) e quem tem saque na fila (Bia) aparecem em avisos separados.
  await expect(dialog.getByRole("note").filter({ hasText: "fica devendo" })).toContainText(cida);
  await expect(dialog.getByRole("note").filter({ hasText: "fica devendo" })).toContainText("o saldo não cobre esta leva");
  await expect(dialog.getByRole("note").filter({ hasText: "fica devendo" })).not.toContainText("já sacou");
  await expect(dialog.getByRole("note").filter({ hasText: "na fila" })).toContainText("Recuse o pedido, senão a prata sai sem saldo.");
  await expect(dialog.getByRole("note").filter({ hasText: "na fila" })).toContainText(bia);
  await expect(dialog.getByRole("note").filter({ hasText: "na fila" })).not.toContainText(cida);
  await expect(dialog.getByRole("note").filter({ hasText: "fica devendo" })).not.toContainText(bia);
  await expect(dialog.getByText("A leva deixa de valer. A prata sai da carteira de todos, nada é apagado, e dá para montar outra leva.")).toBeVisible();
  // Em 390px o diálogo cabe, com o nick longo quebrado e sem rolar para o lado.
  await expectFits(page, dialog);
  await shot(page, `estorno-dialogo-${tag()}`, 1440);
  await shot(page, `estorno-dialogo-${tag()}`, 390);
  await snap(page, `estorno-dialogo-${tag()}`);

  // Motivo obrigatório: sem ele o botão de confirmar fica desligado.
  const submit = dialog.getByRole("button", { name: "Estornar leva" });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("Motivo (obrigatório)").fill("loot contado errado");
  await submit.click();
  await expect(dialog).toBeHidden();

  // A leva aparece estornada, com quem, quando e por quê; sem botão de estornar e sem valores como se valessem.
  await expect(split.getByText("Estornada", { exact: true })).toBeVisible();
  await expect(split.getByText(/Estornada em/)).toContainText("loot contado errado");
  await expect(split.getByText(/Estornada em/)).toContainText("por " + staff);
  await expect(split.getByRole("button", { name: "Estornar leva inteira" })).toHaveCount(0);
  await expect(split.getByText("Leva estornada: os valores abaixo não valem mais.")).toBeVisible();
  await shot(page, `estorno-estornada-${tag()}`, 1440, { fullPage: true });
  await shot(page, `estorno-estornada-${tag()}`, 390, { fullPage: true });

  // Os saldos batem com a prévia: Ana e Bia a zero, Cida fica devendo o que sacou.
  await as.ana();
  expect(await silverBalance(page)).toBe(0n);
  await as.bia();
  expect(await silverBalance(page)).toBe(0n);
  // O pedido da Bia continua na fila: o estorno não cancela nem aprova nada (a staff decide).
  const filaBia = (await (await page.request.get("/api/me/withdrawals")).json()) as { withdrawals: { status: string }[] };
  expect(filaBia.withdrawals.map((w) => w.status)).toEqual(["pending"]);
  await as.cida();
  expect(await silverBalance(page)).toBe(-saldoCida);
  // A linha de extrato da leva fica, e o estorno aparece como lançamento novo.
  const extrato = (await (await page.request.get("/api/me/ledger")).json()) as { entries: { kind: string; memo: string | null }[] };
  expect(extrato.entries.some((e) => e.kind === "reversal" && e.memo === "loot contado errado")).toBe(true);

  // Depois do estorno dá para montar e confirmar uma leva nova no mesmo evento (TASK-098, AC#7).
  await as.staff();
  const nova = await post(page, `/api/events/${event.id}/splits`, { totalSilver: "300000" });
  await post(page, `/api/events/${event.id}/splits/${nova.id}/confirm`, { paidInGameLineIds: [] });
  await page.reload();
  const acerto = await openAcerto(page, eventName);
  await expect(acerto.getByRole("region", { name: "Quem recebeu na leva 2" })).toBeVisible();
  await expect(acerto.getByText("Estornada", { exact: true })).toHaveCount(1);

  // Com 20 devedoras a prévia não empurra o motivo nem o botão para fora: o título abre à vista, e o botão chega com rolagem.
  await page.unroute("**/reversal-preview");
  await page.route("**/reversal-preview", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { people: Record<string, string>[] };
    const base = body.people[0]!;
    body.people = Array.from({ length: 20 }, (_, i) => ({
      ...base,
      userId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      nick: `Devedora${i + 1} ${run}`,
      creditSilver: "100",
      paidInGameSilver: "0",
      balanceSilver: "0",
      balanceAfterSilver: "-100",
      pendingWithdrawalSilver: "0",
    }));
    await route.fulfill({ response: res, json: body });
  });
  const vazio = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await acerto.getByRole("button", { name: "Estornar leva inteira" }).click();
  const grande = page.getByRole("dialog");
  const titulo = grande.getByRole("heading", { name: "Estornar a leva 2 inteira?" });
  await expect(titulo).toBeVisible();
  await expect(titulo).toBeInViewport();
  const devem = grande.getByRole("note").filter({ hasText: "fica devendo" });
  await expect(devem).toBeVisible();
  // O aviso tem altura máxima e rola por dentro: a caixa fica baixa e o conteúdo passa da caixa.
  const caixa = (await devem.boundingBox())!;
  expect(caixa.height).toBeLessThanOrEqual(170);
  expect(await devem.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectFits(page, grande);
  await grande.getByLabel("Motivo (obrigatório)").fill("teste de layout com muitas devedoras");
  const confirmar = grande.getByRole("button", { name: "Estornar leva" });
  await confirmar.scrollIntoViewIfNeeded();
  await expect(confirmar).toBeInViewport();
  await expect(confirmar).toBeEnabled();
  await grande.getByRole("button", { name: "Voltar" }).click();
  await expect(grande).toBeHidden();
  await page.setViewportSize(vazio);
});
