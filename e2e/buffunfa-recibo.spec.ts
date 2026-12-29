import { expect, test, type Page } from "@playwright/test";
import { login, ORIGIN, snap } from "./session";

/**
 * Recibo da Buffunfa depois do pagamento (fix, TASK-117).
 *
 * Pagar exige canal de voz medido, e o e2e roda com o bot desligado, então o pagamento de verdade
 * não acontece aqui: ele é provado nos testes de banco e HTTP. Este spec prova o que a tela faz com
 * um recibo já pago: a linha de quem teve a presença editada depois do pagamento diz isso, quem não
 * recebeu diz "não recebeu no fechamento", e o botão de pagar não aparece. O GET do recibo é
 * interceptado com `page.route`, e o route é desfeito no afterEach.
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");

const selectEvent = (page: Page, eventName: string) =>
  page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();

test("recibo pago mostra a presença editada depois do pagamento e quem não recebeu, sem botão de pagar (TASK-117)", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}r${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const templateName = `Recibo ${run}`;
  const eventName = `Evento recibo ${run}`;

  await login(page, "7811700001", `staffRec${tag()}`, { roles: ["staff"] });
  const roles = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const tank = roles.roles.find((r) => r.name === "Tank")!;
  const template = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: { name: templateName, description: null, minPartySize: 1, maxPartySize: 2, active: true, roles: [{ roleId: tank.id, slots: 2, buffunfaMin: 0, buffunfaMax: 0 }] },
  });
  expect(template.status()).toBe(201);
  const templateId = ((await template.json()) as { id: string }).id;

  await login(page, "7811700002", `callerRec${tag()}`, { roles: ["caller"] });
  const created = await page.request.post("/api/events", { headers: { Origin: ORIGIN }, data: { templateId, name: eventName } });
  expect(created.status()).toBe(201);
  const eventId = ((await created.json()) as { id: string }).id;
  for (const action of ["open", "start", "finish"]) {
    const res = await page.request.post(`/api/events/${eventId}/transitions/${action}`, { headers: { Origin: ORIGIN }, data: {} });
    expect(res.status(), `transição ${action}`).toBe(200);
  }

  // Recibo já pago: uma pessoa recebeu e depois teve a presença editada; outra ficou de fora e subiu para 95% depois.
  const receipt = {
    id: eventId,
    windowMs: 3_600_000,
    measured: true,
    paidAt: "2026-03-01T22:00:00.000Z",
    total: "25",
    lines: [
      {
        key: "9001",
        userId: "00000000-0000-4000-8000-000000000001",
        nick: "Tanque Recibo",
        roleName: "Tank",
        presenceMs: 0,
        presenceBp: 0,
        roleValue: "25",
        amount: "25",
        skip: null,
        presenceEditedAfterPayment: true,
      },
      {
        key: "9002",
        userId: "00000000-0000-4000-8000-000000000002",
        nick: "Ficou de Fora",
        roleName: "Tank",
        presenceMs: 1_800_000,
        presenceBp: 9_500,
        roleValue: "25",
        amount: "0",
        skip: "not_paid",
        presenceEditedAfterPayment: true,
      },
    ],
  };
  await page.route(new RegExp(`/api/events/${eventId}/attendance$`), (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(receipt) }) : route.continue(),
  );

  await page.goto("/staff/eventos");
  await selectEvent(page, eventName);
  const painel = page.getByRole("region", { name: eventName });
  const buffunfa = painel.getByRole("region", { name: "Buffunfa por presença" });

  await expect(buffunfa.getByText("pago em", { exact: false })).toBeVisible();
  await expect(buffunfa.getByText("1 pessoa recebeu — 25 de Buffunfa criada no fechamento.")).toBeVisible();
  // A linha de quem recebeu diz que a presença mudou depois do pagamento, em texto de apoio.
  const recebeu = buffunfa.getByRole("row").filter({ hasText: "Tanque Recibo" });
  await expect(recebeu.getByText("presença mudou depois do pagamento; vale o que foi pago")).toBeVisible();
  await expect(buffunfa.getByRole("columnheader", { name: "Presença atual" })).toBeVisible();
  // Quem não recebeu continua na lista com o motivo do recibo, não com o da conta de hoje.
  const ficou = buffunfa.getByRole("row").filter({ hasText: "Ficou de Fora" });
  await expect(ficou.getByText("não recebeu no fechamento")).toBeVisible();
  await expect(ficou.getByText("presença mudou depois do pagamento; vale o que foi pago")).toBeVisible();
  await expect(ficou.getByText("0 BUF")).toBeVisible();
  // Pago: não há botão de pagar nem campo de valor por role.
  await expect(buffunfa.getByRole("button", { name: "Pagar Buffunfa" })).toHaveCount(0);
  // Em 390 a coluna de Buffunfa cabe inteira: o valor pago não pode ficar cortado na borda.
  const tabela = buffunfa.getByRole("table");
  expect(await tabela.evaluate((el) => el.getBoundingClientRect().width - el.parentElement!.clientWidth)).toBeLessThanOrEqual(0.5);
  await snap(page, `buffunfa-recibo-${tag()}`);
});
