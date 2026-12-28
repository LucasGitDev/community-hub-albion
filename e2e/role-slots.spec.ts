import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { discordId, login, ORIGIN } from "./session";

/**
 * Vagas de uma role com o evento já criado (TASK-091) pelo painel, ponta a ponta.
 *
 * O que só aqui aparece: que o aumento diz o efeito **antes** de salvar ("2 da espera entram"), que a
 * redução abaixo dos confirmados fica bloqueada com o motivo escrito na tela, que com o evento em
 * andamento o aumento não promove ninguém, e que com o evento finalizado o número vira leitura.
 *
 * Os inscritos entram por contextos de navegador próprios: cada um tem sua sessão, e o caller continua
 * logado na página dele.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
/** Pasta dos screenshots da tarefa (área visível, 1440 e 390). Vem de env para não ficar caminho fixo no repo. */
const SHOTS = process.env.E2E_SHOTS_DIR;

/**
 * Screenshot da área visível. Cada largura sai só no projeto que a representa: o mobile emula celular
 * (DPR 2.625), e tirar 1440 com ele deixa a página vazia. `anchor` rola o roster para a vista antes.
 */
async function shot(page: Page, name: string, anchor?: Locator) {
  const project = test.info().project.name;
  const width = project === "mobile" ? 390 : 1440;
  if (!SHOTS) return;
  if (project === "mobile") await page.setViewportSize({ width: 390, height: 844 });
  if (anchor) await anchor.scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: false });
}

/** Sessão própria para um inscrito: o caller da página continua do jeito que estava. */
async function memberContext(browser: Browser, index: string, username: string): Promise<BrowserContext> {
  const ctx = await browser.newContext({ baseURL: ORIGIN, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const res = await ctx.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(index), username, roles: [] },
    headers: { Origin: ORIGIN },
  });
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

test("caller aumenta vagas promovendo da espera, vê a recusa ao reduzir, e com o evento em andamento não promove", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const run = `${tag()}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const templateName = `Vagas ${run}`;
  const eventName = `Vagas do evento ${run}`;

  await login(page, "090", "staffV", { roles: ["staff"] });
  await createTemplate(page, templateName);

  await login(page, "091", "callerV", { roles: ["caller"] });
  await page.goto("/staff/eventos");
  await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: new RegExp(templateName) }).click();
  await dialog.getByLabel("Nome do evento").fill(eventName);
  await dialog.getByRole("button", { name: "Criar evento" }).click();
  await expect(page.getByText("Evento criado")).toBeVisible();
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  const detail = page.getByRole("region", { name: eventName });
  await detail.getByRole("button", { name: "Abrir inscrições" }).click();
  await expect(page.getByText("Inscrições abertas").first()).toBeVisible();

  // Um confirmado em Tank (1 vaga) e dois na espera, mais um terceiro na espera depois (ordem: A, B, C, D).
  const eventId = (await (await page.request.get("/api/events")).json()).events.find((e: { name: string }) => e.name === eventName).id as string;
  const tankId = (await (await page.request.get(`/api/events/${eventId}`)).json()).roles.find((r: { name: string }) => r.name === "Tank").id as string;
  const joinTank = async (ctx: BrowserContext) => {
    const res = await ctx.request.post(`/api/events/${eventId}/signups`, { headers: { Origin: ORIGIN }, data: { slotId: tankId } });
    expect(res.status()).toBe(200);
  };
  const [a, b, c, d] = await Promise.all([
    memberContext(browser, "092", `ana${run}`),
    memberContext(browser, "093", `bia${run}`),
    memberContext(browser, "094", `caio${run}`),
    memberContext(browser, "095", `duda${run}`),
  ]);
  await joinTank(a);
  await joinTank(b);
  await joinTank(c);
  await joinTank(d);

  // O painel do caller foi aberto antes dos inscritos: recarrega e reabre o evento para ver a espera já.
  await page.reload();
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  const roster = detail.getByRole("region", { name: "Role Tank" });
  await expect(roster.getByText("Lista de espera desta role")).toBeVisible();

  // Fechado: só o cabeçalho com "Mudar vagas", sem campo nem Salvar.
  const toggle = roster.getByRole("button", { name: /vagas de Tank$/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(roster.getByLabel("Vagas de Tank", { exact: true })).toHaveCount(0);
  await shot(page, "fechado", roster);
  if (test.info().project.name === "mobile") {
    // DoD: o botão de abrir também tem alvo de toque de 44px no celular.
    const box = await toggle.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }

  // Abre o editor só ao tocar em "Mudar vagas".
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  // AC#1/AC#3: aumentar em 2 diz o efeito antes de salvar.
  const vagas = roster.getByLabel("Vagas de Tank", { exact: true });
  await expect(vagas).toHaveValue("1");
  await roster.getByRole("button", { name: "Acrescentar uma vaga em Tank" }).click();
  await roster.getByRole("button", { name: "Acrescentar uma vaga em Tank" }).click();
  await expect(vagas).toHaveValue("3");
  await expect(roster.getByText("2 da espera entram.")).toBeVisible();
  await shot(page, "aumento-antes-de-salvar", roster);
  await roster.getByRole("button", { name: "Salvar vagas" }).click();
  await expect(page.getByText("Tank: 3 vagas", { exact: true })).toBeVisible();
  // Salvou: o editor recolhe e o foco volta ao botão "Mudar vagas".
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(roster.getByLabel("Vagas de Tank", { exact: true })).toHaveCount(0);
  await expect(roster.getByText("3/3")).toBeVisible();

  // Promovidos em ordem (B e C), D continua na espera e vira 1º.
  const signups = (await (await page.request.get(`/api/events/${eventId}/signups`)).json()).signups as { roleName: string; status: string; position: number; userId: string }[];
  const tank = signups.filter((s) => s.roleName === "Tank");
  expect(tank.filter((s) => s.status === "confirmed")).toHaveLength(3);
  expect(tank.find((s) => s.status === "waitlist")).toMatchObject({ position: 1 });

  // AC#2: com 3 confirmados em Tank, reduzir abaixo é recusado e o motivo fica na tela.
  await toggle.click();
  await expect(roster.getByText("Para tirar mais vagas, tire um confirmado antes.")).toBeVisible();
  await expect(roster.getByRole("button", { name: "Tirar uma vaga de Tank" })).toBeDisabled();
  await vagas.fill("1");
  await expect(roster.getByText("Não dá para reduzir para 1: há 3 confirmados em Tank. Tire 2 antes.")).toBeVisible();
  await expect(roster.getByRole("button", { name: "Salvar vagas" })).toBeDisabled();
  await shot(page, "redução-bloqueada", roster);
  if (test.info().project.name === "mobile") {
    // DoD: alvos de toque de 44px no celular, e nenhuma rolagem horizontal da página.
    const minus = await roster.getByRole("button", { name: "Tirar uma vaga de Tank" }).boundingBox();
    expect(minus!.height).toBeGreaterThanOrEqual(44);
    expect(minus!.width).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
  await vagas.fill("3");
  await expect(roster.getByRole("button", { name: "Salvar vagas" })).toBeDisabled();
  // Cancelar fecha sem gravar e devolve o foco ao botão.
  await roster.getByRole("button", { name: "Cancelar" }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();

  // AC#4: com o evento em andamento, aumentar não promove ninguém sozinho.
  await detail.getByRole("button", { name: "Iniciar evento" }).click();
  await expect(detail.getByRole("button", { name: "Finalizar evento" })).toBeVisible();
  await toggle.click();
  await roster.getByRole("button", { name: "Acrescentar uma vaga em Tank" }).click();
  await expect(roster.getByText("Ninguém entra sozinho com o evento em andamento.")).toBeVisible();
  await shot(page, "em-andamento", roster);
  await roster.getByRole("button", { name: "Salvar vagas" }).click();
  await expect(page.getByText("Tank: 4 vagas", { exact: true })).toBeVisible();
  const after = (await (await page.request.get(`/api/events/${eventId}/signups`)).json()).signups as { roleName: string; status: string; position: number }[];
  expect(after.filter((s) => s.roleName === "Tank" && s.status === "waitlist")).toHaveLength(1);
  expect(after.filter((s) => s.roleName === "Tank" && s.status === "confirmed")).toHaveLength(3);

  // AC#6 do painel: finalizado vira só leitura, sem campo nem Salvar.
  await detail.getByRole("button", { name: "Finalizar evento" }).click();
  await expect(page.getByText("Evento finalizado").first()).toBeVisible();
  // Finalizado abre na aba do acerto; o roster fica na aba "Inscritos".
  await detail.getByRole("tab", { name: "Inscritos" }).click();
  await expect(roster.getByLabel("Vagas de Tank", { exact: true })).toHaveCount(0);
  await expect(roster.getByRole("button", { name: /vagas de Tank$/ })).toHaveCount(0);
  await expect(roster.getByRole("button", { name: "Salvar vagas" })).toHaveCount(0);
  await expect(roster.getByText("3/4")).toBeVisible();
  await shot(page, "so-leitura", roster);

  await Promise.all([a, b, c, d].map((ctx) => ctx.close()));
});

/** Evento aberto com a role Tank (1 vaga, sem inscritos) e o roster do caller na tela. */
async function openTankEvent(page: Page, staffIndex: string, callerIndex: string, run: string) {
  const templateName = `Vagas ${run}`;
  const eventName = `Vagas do evento ${run}`;
  await login(page, staffIndex, `staff${run}`, { roles: ["staff"] });
  await createTemplate(page, templateName);

  await login(page, callerIndex, `caller${run}`, { roles: ["caller"] });
  await page.goto("/staff/eventos");
  await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: new RegExp(templateName) }).click();
  await dialog.getByLabel("Nome do evento").fill(eventName);
  await dialog.getByRole("button", { name: "Criar evento" }).click();
  await expect(page.getByText("Evento criado")).toBeVisible();
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  const detail = page.getByRole("region", { name: eventName });
  await detail.getByRole("button", { name: "Abrir inscrições" }).click();
  await expect(page.getByText("Inscrições abertas").first()).toBeVisible();
  // Os toasts de criação e abertura cobrem o roster no celular: espera saírem antes de mexer no editor.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  return { detail, roster: detail.getByRole("region", { name: "Role Tank" }) };
}

const SLOTS_PATCH = /\/api\/events\/[^/]+\/roles\/[^/]+\/slots$/;

test("erro da API com a gravação em curso: o editor não fecha, mostra o erro e devolve o foco ao campo", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { roster } = await openTankEvent(page, "096", "097", run);

  const toggle = roster.getByRole("button", { name: /vagas de Tank$/ });
  await toggle.click();
  const close = roster.getByRole("button", { name: "Fechar vagas de Tank" });
  await expect(close).toHaveAttribute("aria-expanded", "true");
  const vagas = roster.getByLabel("Vagas de Tank", { exact: true });
  await roster.getByRole("button", { name: "Acrescentar uma vaga em Tank" }).click();
  await expect(vagas).toHaveValue("2");

  // API atrasada e com 500: a gravação fica em curso por um tempo visível.
  await page.route(SLOTS_PATCH, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await new Promise((r) => setTimeout(r, 2500));
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada ao gravar as vagas." }) });
  });

  await roster.getByRole("button", { name: "Salvar vagas" }).click();
  await expect(roster.getByRole("button", { name: "Salvando…" })).toBeVisible();
  // Com a gravação em curso nada fecha: nem o botão do cabeçalho, nem Esc, nem Cancelar.
  await close.click();
  await page.keyboard.press("Escape");
  await expect(roster.getByRole("button", { name: "Cancelar" })).toBeDisabled();
  await expect(close).toHaveAttribute("aria-expanded", "true");
  await expect(vagas).toBeVisible();

  // Erro: a frase da API aparece, o número digitado fica e o foco volta ao campo.
  await expect(roster.getByText("Falha simulada ao gravar as vagas.")).toBeVisible();
  await expect(vagas).toHaveValue("2");
  await expect(vagas).toBeFocused();
  await expect(close).toHaveAttribute("aria-expanded", "true");
  await shot(page, "erro-ao-salvar", roster);

  // Recuperação: a API volta, salvar fecha e devolve o foco ao botão.
  await page.unroute(SLOTS_PATCH);
  await roster.getByRole("button", { name: "Salvar vagas" }).click();
  await expect(page.getByText("Tank: 2 vagas", { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(roster.getByText("0/2")).toBeVisible();
});

test("editor pelo teclado: Enter abre no campo, Tab chega a Cancelar, Esc fecha e devolve o foco ao botão", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { roster } = await openTankEvent(page, "098", "099", run);

  const toggle = roster.getByRole("button", { name: /vagas de Tank$/ });
  await toggle.focus();
  await page.keyboard.press("Enter");
  const vagas = roster.getByLabel("Vagas de Tank", { exact: true });
  await expect(vagas).toBeFocused();
  // Piso: com 1 vaga, o "−" fica desabilitado e o texto diz o motivo.
  await expect(roster.getByRole("button", { name: "Tirar uma vaga de Tank" })).toBeDisabled();
  await expect(roster.getByText("Mínimo de 1 vaga.")).toBeVisible();
  // Teto: com 300 vagas, o "+" fica desabilitado e o texto diz o motivo.
  await vagas.fill("300");
  await expect(roster.getByRole("button", { name: "Acrescentar uma vaga em Tank" })).toBeDisabled();
  await expect(roster.getByText("Máximo de 300 vagas.")).toBeVisible();
  await vagas.fill("1");

  // Sem mudança, Salvar fica fora da ordem de Tab: do campo, Tab vai a "+" e depois a Cancelar.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(roster.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(vagas).toHaveCount(0);
});
