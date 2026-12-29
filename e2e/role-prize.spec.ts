import { expect, test } from "@playwright/test";
import { login, ORIGIN, snap } from "./session";

/**
 * Prêmio em Buffunfa por role (TASK-090, ME1 e ME2): o caller define o valor em rascunho, o membro vê o
 * prêmio na lista **antes** de se inscrever, e role com zero não mostra nada. Desktop e mobile.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");

test("caller define o prêmio em rascunho; o membro vê antes de se inscrever; zero não mostra nada", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}p${Date.now().toString(36)}`;
  const eventName = `Prêmio ${run}`;

  await login(page, "78000000000000001", `staffPrize${tag()}`, { roles: ["staff"] });
  const { roles } = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const template = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: {
      name: `Prêmio ${run}`,
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 2, buffunfaMin: 0, buffunfaMax: 0 },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 },
      ],
    },
  });
  expect(template.status()).toBe(201);
  const templateId = ((await template.json()) as { id: string }).id;

  await login(page, "78000000000000002", `callerPrize${tag()}`, { roles: ["caller"] });
  const created = await page.request.post("/api/events", { headers: { Origin: ORIGIN }, data: { templateId, name: eventName } });
  expect(created.status()).toBe(201);
  const eventId = ((await created.json()) as { id: string }).id;

  // Em rascunho: o caller põe 40 na Tank pela Central. A Healer fica em zero.
  await page.goto("/staff/eventos");
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  const detail = page.getByRole("region", { name: eventName });
  // Recolhido por padrão, para a lista de inscritos continuar à vista; o resumo diz quantas roles pagam.
  const prize = detail.getByRole("group").filter({ hasText: "Prêmio em Buffunfa por role" });
  await expect(prize.getByText("nenhuma role paga")).toBeVisible();
  await prize.getByText("Prêmio em Buffunfa por role").click();
  const tankField = detail.getByRole("textbox", { name: "Buffunfa por presença na role Tank" });
  await tankField.fill("40");
  await tankField.press("Enter");
  await expect(page.getByText("Tank: 40 de Buffunfa")).toBeVisible();
  // Aplicar não fecha o editor, e o resumo acompanha.
  await expect(tankField).toHaveValue("40");
  await expect(prize.getByText("1 de 2 roles pagam")).toBeVisible();
  await snap(page, "premio-por-role");

  // Inscrições abertas: a partir daqui o membro vê a lista.
  const opened = await page.request.post(`/api/events/${eventId}/transitions/open`, { headers: { Origin: ORIGIN }, data: {} });
  expect(opened.status()).toBe(200);

  await login(page, "78000000000000003", `memberPrize${tag()}`, { roles: ["member"] });
  // A API entrega o valor a membro comum, que é quem precisa ver antes de se inscrever.
  const list = (await (await page.request.get("/api/events")).json()) as { events: { id: string; roles: { name: string; buffunfaValue: string }[] }[] };
  const mine = list.events.find((e) => e.id === eventId)!;
  expect(mine.roles.map((r) => [r.name, r.buffunfaValue])).toEqual([
    ["Tank", "40"],
    ["Healer", "0"],
  ]);

  await page.goto("/eventos");
  const row = page.getByRole("listitem").filter({ hasText: eventName });
  await expect(row).toBeVisible();
  // Nome acessível da role inclui o prêmio e a condição de presença; o texto de condição aparece uma vez no evento.
  const tank = row.getByRole("button", { name: /^Tank, 0 de 2 vagas\. Prêmio de 40 BUF com 90% de presença na call/ });
  await expect(tank).toBeVisible();
  await expect(tank).toContainText("prêmio 40 BUF");
  await expect(row.getByText("Prêmio em Buffunfa: precisa de 90% de presença na call.")).toHaveCount(1);
  // Zero: nome acessível igual ao de antes do prêmio, nenhum "BUF" no botão e nenhum prêmio na lista.
  const healer = row.getByRole("button", { name: /^Healer, / });
  await expect(healer).toHaveAccessibleName("Healer, 0 de 1 vagas");
  await expect(healer).not.toContainText("BUF");
  // Alvo de toque: 44px no celular.
  if (tag() === "M") expect((await tank.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
