import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { discordId, login, ORIGIN } from "./session";

/**
 * Roles do evento já criado (TASK-092, ME6) pela Central, ponta a ponta, desktop e celular: adicionar com
 * nome livre, renomear com inscrito, remover vazia, e recusar remover com inscrito (sem botão de confirmar).
 *
 * Capturas: `E2E_SHOTS_DIR` recebe 1440 (desktop) e 390 (celular), claro e escuro. Sem a variável, não grava.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const SHOTS = process.env.E2E_SHOTS_DIR;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  const mobile = test.info().project.name === "mobile";
  const before = page.viewportSize()!;
  const width = mobile ? 390 : 1440;
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width, height: before.height });
  // O tema é a classe `dark` no <html> (theme.tsx): trocar só ela mantém o diálogo aberto entre as duas capturas.
  for (const theme of ["claro", "escuro"]) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "escuro");
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}-${width}.png`), fullPage: false });
  }
  await page.setViewportSize(before);
}

async function memberContext(browser: Browser, index: string, username: string): Promise<BrowserContext> {
  const ctx = await browser.newContext({ baseURL: ORIGIN, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const res = await ctx.request.post("/api/auth/dev-login", { data: { discordId: discordId(index), username, roles: [] }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(204);
  return ctx;
}

async function createTemplate(page: Page, name: string): Promise<void> {
  const { roles } = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const res = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: {
      name,
      description: null,
      minPartySize: 2,
      maxPartySize: 4,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: "0", buffunfaMax: "0" },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 1, buffunfaMin: "0", buffunfaMax: "0" },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
}

test("caller adiciona, renomeia com inscrito, recusa remover com inscrito e remove a vazia", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const run = `${tag()}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const templateName = `Roles ${run}`;
  const eventName = `Roles do evento ${run}`;

  await login(page, "0a0", "staffR", { roles: ["staff"] });
  await createTemplate(page, templateName);

  await login(page, "0a1", "callerR", { roles: ["caller"] });
  await page.goto("/staff/eventos");
  await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("button", { name: new RegExp(templateName) }).click();
  await create.getByLabel("Nome do evento").fill(eventName);
  await create.getByRole("button", { name: "Criar evento" }).click();
  await expect(page.getByText("Evento criado")).toBeVisible();
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  const detail = page.getByRole("region", { name: eventName });
  await detail.getByRole("button", { name: "Abrir inscrições" }).click();
  await expect(page.getByText("Inscrições abertas").first()).toBeVisible();

  // Um inscrito em Tank: a role não pode sair da lista sem ele ser movido.
  const eventId = (await (await page.request.get("/api/events")).json()).events.find((e: { name: string }) => e.name === eventName).id as string;
  const tankId = (await (await page.request.get(`/api/events/${eventId}`)).json()).roles.find((r: { name: string }) => r.name === "Tank").id as string;
  const member = await memberContext(browser, "0a2", `ana${run}`);
  expect((await member.request.post(`/api/events/${eventId}/signups`, { headers: { Origin: ORIGIN }, data: { slotId: tankId } })).status()).toBe(200);
  await page.reload();
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();

  // Catálogo fora do ar: o diálogo avisa, oferece tentar de novo e o nome livre continua valendo.
  await page.route("**/api/event-roles", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await detail.getByRole("button", { name: "Adicionar role", exact: true }).click();
  const broken = page.getByRole("dialog");
  await expect(broken.getByRole("alert")).toBeVisible();
  await expect(broken.getByRole("button", { name: "Adicionar role", exact: true })).toBeEnabled();
  // Nome repetido: a recusa da API aparece dentro do diálogo, que continua aberto.
  await broken.getByLabel("Nome da role").fill(" tank ");
  await broken.getByRole("button", { name: "Adicionar role", exact: true }).click();
  await expect(broken.getByText(/Já existe uma role "tank" neste evento/)).toBeVisible();
  await shot(page, "adicionar-erro");
  await page.unroute("**/api/event-roles");
  await broken.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(broken.getByRole("option", { name: "Healer" })).toHaveCount(1);
  await broken.getByRole("button", { name: "Cancelar" }).click();
  await expect(broken).toHaveCount(0);

  // 1. Adicionar com nome livre, com vagas e prêmio.
  await detail.getByRole("button", { name: "Adicionar role", exact: true }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Nome da role").fill("Guilda Livre");
  await add.getByLabel("Vagas").fill("2");
  await add.getByLabel("Prêmio (BUF)").fill("30");
  // Vagas e prêmio na mesma linha: a dica do prêmio não pode empurrar o campo ao lado.
  const slotsBox = (await add.getByLabel("Vagas").boundingBox())!;
  const prizeBox = (await add.getByLabel("Prêmio (BUF)").boundingBox())!;
  expect(Math.abs(slotsBox.y - prizeBox.y)).toBeLessThanOrEqual(2);
  await shot(page, "adicionar");
  await add.getByRole("button", { name: "Adicionar role", exact: true }).click();
  await expect(add).toHaveCount(0);
  await expect(detail.getByRole("region", { name: "Role Guilda Livre" })).toBeVisible();

  // 2. Renomear a role com inscrito: o nome novo aparece e a inscrita continua em Tank → Escudo.
  const tank = detail.getByRole("region", { name: "Role Tank" });
  await tank.getByRole("button", { name: "Ações da role Tank" }).click();
  await page.getByRole("menuitem", { name: "Renomear" }).click();
  const rename = page.getByRole("dialog");
  await rename.getByLabel("Nome").fill("Escudo");
  await shot(page, "renomear");
  await rename.getByRole("button", { name: "Salvar nome" }).click();
  await expect(rename).toHaveCount(0);
  const escudo = detail.getByRole("region", { name: "Role Escudo" });
  await expect(escudo.getByText(`ana${run}`)).toBeVisible();

  // 3. Remover com inscrito: a frase diz quantas pessoas mover e não há botão de confirmar.
  await escudo.getByRole("button", { name: "Ações da role Escudo" }).click();
  await page.getByRole("menuitem", { name: "Remover" }).click();
  const refused = page.getByRole("dialog");
  await expect(refused.getByText("Há 1 pessoa em Escudo. Mova essa pessoa para outra role antes de remover.")).toBeVisible();
  await expect(refused.getByRole("button", { name: "Remover role" })).toHaveCount(0);
  await shot(page, "remover-recusado");
  await refused.getByRole("button", { name: "Entendi" }).click();
  await expect(refused).toHaveCount(0);

  // 4. Remover a vazia: confirma e a role sai da lista.
  const guilda = detail.getByRole("region", { name: "Role Guilda Livre" });
  await guilda.getByRole("button", { name: "Ações da role Guilda Livre" }).click();
  await page.getByRole("menuitem", { name: "Remover" }).click();
  const confirm = page.getByRole("dialog");
  await shot(page, "remover");
  await confirm.getByRole("button", { name: "Remover role" }).click();
  await expect(detail.getByRole("region", { name: "Role Guilda Livre" })).toHaveCount(0);

  await shot(page, "lista-final");
  await member.close();
});
