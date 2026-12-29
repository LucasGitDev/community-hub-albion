import { expect, test, type Page } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/**
 * Quem ficou na espera conta 0% no acerto (ME9, TASK-115).
 *
 * O que este spec prova na tela: quem está na espera e nunca foi aceito aparece com o selo
 * "ficou na espera" e presença 0%, sem cara de erro; o caller sobe essa presença na mão e a prata
 * aparece na mesma tecla. A regra do banco (zero sem edição, tempo medido visível, Buffunfa) está nos
 * testes de integração: aqui não há bot, então não existe voz medida para a espera.
 *
 * Um confirmado e um na espera de propósito: com um só, qualquer presença dá 100% da divisão.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const suffix = () => (tag() === "M" ? "9" : "8");

async function login(page: Page, base: string, username: string, roles: string[] = []) {
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(base), username: `${username}${suffix()}`, roles },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
}

const selectEvent = (page: Page, eventName: string) =>
  page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();

test("quem ficou na espera aparece com 0% e o selo, e o caller sobe a presença na mão (ME9)", async ({ page }) => {
  test.setTimeout(180_000);
  const run = `${tag()}e${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const templateName = `Espera ${run}`;
  const eventName = `Evento espera ${run}`;
  const confirmadoNick = `confirmadoEsp${suffix()}`;
  const esperaNick = `esperaEsp${suffix()}`;

  await login(page, "78115000000000001", "staffEsp", ["staff"]);
  const roles = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const tank = roles.roles.find((r) => r.name === "Tank")!;
  expect(
    (
      await page.request.post("/api/event-templates", {
        headers: { Origin: ORIGIN },
        data: { name: templateName, description: null, minPartySize: 1, maxPartySize: 2, active: true, roles: [{ roleId: tank.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 }] },
      })
    ).status(),
  ).toBe(201);

  await login(page, "78115000000000002", "callerEsp", ["caller"]);
  await page.goto("/staff/eventos");
  await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
  const novo = page.getByRole("dialog");
  await novo.getByRole("button", { name: new RegExp(templateName) }).click();
  await novo.getByLabel("Nome do evento").fill(eventName);
  await novo.getByRole("button", { name: "Criar evento" }).click();
  await expect(page.getByText("Evento criado").first()).toBeVisible();

  await selectEvent(page, eventName);
  await page.getByRole("region", { name: eventName }).getByRole("button", { name: "Abrir inscrições" }).click();
  await expect(page.getByText("Inscrições abertas").first()).toBeVisible();

  // Primeiro entra na vaga; o segundo cai na espera, porque a role tem uma vaga só.
  await login(page, "78115000000000003", "confirmadoEsp");
  await page.goto("/eventos");
  await page.getByRole("listitem").filter({ hasText: eventName }).first().getByRole("button", { name: /^Tank, 0 de 1/ }).click();
  await expect(page.getByText("Vaga garantida em Tank")).toBeVisible();

  await login(page, "78115000000000004", "esperaEsp");
  await page.goto("/eventos");
  await page.getByRole("listitem").filter({ hasText: eventName }).first().getByRole("button", { name: /^Tank, 1 de 1/ }).click();
  await expect(page.getByText("Você entrou na espera de Tank")).toBeVisible();

  await login(page, "78115000000000002", "callerEsp", ["caller"]);
  await page.goto("/staff/eventos");
  await selectEvent(page, eventName);
  const painel = page.getByRole("region", { name: eventName });
  await painel.getByRole("button", { name: "Iniciar evento" }).click();
  await expect(painel.getByText("Acontecendo agora")).toBeVisible();
  await painel.getByRole("button", { name: "Finalizar evento" }).click();
  await expect(painel.getByText("Finalizado", { exact: true })).toBeVisible();

  await page.reload();
  await selectEvent(page, eventName);
  const acerto = page.getByRole("region", { name: eventName }).getByRole("region", { name: "Loot split" });
  await acerto.getByLabel("Total arrecadado na leva").fill("30.000.000");

  // Sem voz no e2e, a espera está em 0% como qualquer um: o selo diz por que, e não há erro na tela.
  const linhaEspera = acerto.getByRole("row").filter({ hasText: esperaNick });
  await expect(linhaEspera.getByText("ficou na espera")).toBeVisible();
  await expect(linhaEspera.getByLabel(`Presença de ${esperaNick} em porcentagem`)).toHaveValue("0");
  await expect(linhaEspera.getByText("apareceu sem inscrição")).toHaveCount(0);
  // A dica diz por que é zero, sem parecer erro, e o campo a lê junto com o selo.
  const dica = "Não foi aceito no evento, então conta 0%. Para incluir, digite a presença.";
  await expect(linhaEspera.getByText(dica)).toBeVisible();
  await expect(linhaEspera.getByLabel(`Presença de ${esperaNick} em porcentagem`)).toHaveAccessibleDescription(new RegExp(`ficou na espera.*${dica.slice(0, 20)}`));
  await expect(acerto.getByRole("button", { name: "Calcular divisão" })).toBeDisabled();

  // O caller sobe a presença da espera na mão (100% e 50%): a prata sai dela, na mesma tela.
  await acerto.getByLabel(`Presença de ${confirmadoNick} em porcentagem`).fill("100");
  await acerto.getByLabel(`Presença de ${esperaNick} em porcentagem`).fill("50");
  await expect(acerto.getByText("de presença somada, entre 2 pessoas")).toBeVisible();
  await expect(acerto.getByText("66,67%", { exact: false }).first()).toBeVisible();
  await expect(acerto.getByText("33,33%", { exact: false }).first()).toBeVisible();
  await expect(acerto.getByText("20.001.000").first()).toBeVisible();
  await expect(acerto.getByText("9.999.000").first()).toBeVisible();
  await expect(linhaEspera.getByText("ficou na espera")).toBeVisible();
  // Com 50% a dica some, e a descrição acessível fica só com o selo.
  await expect(linhaEspera.getByText(dica)).toHaveCount(0);
  await expect(linhaEspera.getByLabel(`Presença de ${esperaNick} em porcentagem`)).toHaveAccessibleDescription(/ficou na espera/);

  await acerto.getByRole("button", { name: "Calcular divisão" }).click();
  await expect(page.getByText("Divisão calculada").first()).toBeVisible();
});
