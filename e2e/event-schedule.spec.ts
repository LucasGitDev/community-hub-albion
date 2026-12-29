import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { login, ORIGIN, discordId } from "./session";

/**
 * Horário do evento e reabertura de inscrições pelo painel, ponta a ponta (TASK-094, ME7/ME8).
 *
 * O que só aqui aparece: o campo de horário é de Brasília mesmo com o navegador em outro fuso; reabrir com
 * fechamento ou início já passados pede horário novo; em andamento e para quem não conduz o evento os botões
 * somem; a frase da API chega ao diálogo com o formulário preservado e o foco na mensagem.
 */

/** Rotas interceptadas não vazam para o teste seguinte: uma busca no ar no fim derrubaria o worker. */
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const SHOTS = process.env.E2E_SHOTS_DIR;
/** Horários de teste no futuro distante, para nenhum agendador fechar nada no meio da spec. */
const START = "2027-01-15T09:30"; // Brasília = 12:30 UTC
const START_NOW_09_30 = "2027-01-15T09:30";
const CLOSE = "2027-01-15T08:00"; // Brasília = 11:00 UTC

async function shot(page: Page, name: string, anchor?: Locator) {
  if (!SHOTS) return;
  const mobile = test.info().project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  if (anchor) await anchor.scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}-${mobile ? 390 : 1440}.png`), fullPage: false });
}

/** Sessão própria para quem só entra em evento (membro), ou para outro caller. */
async function sessionFor(browser: Browser, index: string, username: string, roles: string[] = []): Promise<BrowserContext> {
  const ctx = await browser.newContext({ baseURL: ORIGIN, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const res = await ctx.request.post("/api/auth/dev-login", { data: { discordId: discordId(index), username, roles }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(204);
  return ctx;
}

async function api(page: Page, method: "GET" | "POST" | "PATCH", path: string, data?: unknown) {
  const res = await page.request.fetch(path, { method, data, headers: { Origin: ORIGIN } });
  const text = await res.text();
  return { status: res.status(), json: text ? JSON.parse(text) : null };
}

/**
 * Template é de staff (criar template exige `create EventTemplate`). Vai por um contexto de API próprio, com
 * login de staff, para não trocar a sessão do caller da página.
 */
async function createTemplate(browser: Browser, key: string, name: string): Promise<string> {
  const ctx = await browser.newContext({ baseURL: ORIGIN });
  const login = await ctx.request.post("/api/auth/dev-login", { data: { discordId: discordId(`tpl-${key}`), username: `tpl${key}`, roles: ["staff"] }, headers: { Origin: ORIGIN } });
  expect(login.status()).toBe(204);
  const { roles } = (await (await ctx.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const res = await ctx.request.post("/api/event-templates", {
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
  const body = await res.text();
  expect(res.status(), body).toBe(201);
  await ctx.close();
  return (JSON.parse(body) as { id: string }).id;
}

/** Evento criado pela API (setup). Quem cria vira o caller da sessão. */
async function createEvent(page: Page, templateId: string, name: string, extra: { startsAt?: string | null; signupsCloseAt?: string | null } = {}): Promise<string> {
  const res = await api(page, "POST", "/api/events", { templateId, name, description: null, startsAt: null, signupsCloseAt: null, ...extra });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.id as string;
}

async function transition(page: Page, eventId: string, action: "open" | "close" | "start") {
  const res = await api(page, "POST", `/api/events/${eventId}/transitions/${action}`, {});
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

/** Abre o evento pelo id no painel: `?evento=` seleciona direto, sem depender da lista. */
async function openEventPanel(page: Page, eventId: string): Promise<void> {
  await page.goto(`/staff/eventos?evento=${eventId}`);
  await expect(page.locator("section[aria-labelledby='staff-events-detail']")).toBeVisible();
}

const panel = (page: Page) => page.locator("section[aria-labelledby='staff-events-detail']");
const dialog = (page: Page) => page.getByRole("dialog");

async function saveSchedule(page: Page, fields: { start?: string; close?: string }) {
  const d = dialog(page);
  if (fields.start !== undefined) await d.getByLabel("Início previsto", { exact: true }).fill(fields.start);
  if (fields.close !== undefined) await d.getByLabel("Fechamento das inscrições", { exact: true }).fill(fields.close);
  await d.getByRole("button", { name: "Salvar horário" }).click();
}

test("caller muda o horário em rascunho, aberto e fechado, e o valor vai ao servidor em Brasília", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "400", `caller${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Horário ${run}`);
  const eventId = await createEvent(page, templateId, `Horário ${run}`);
  await openEventPanel(page, eventId);

  // Rascunho.
  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByText("Horário de Brasília")).toBeVisible();
  await saveSchedule(page, { start: START, close: CLOSE });
  await expect(page.getByText("Horário salvo")).toBeVisible();
  let ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.startsAt).toBe("2027-01-15T12:30:00.000Z");
  expect(ev.signupsCloseAt).toBe("2027-01-15T11:00:00.000Z");

  // Aberto.
  await transition(page, eventId, "open");
  await page.reload();
  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await saveSchedule(page, { start: "2027-01-15T10:00" });
  await expect(page.getByText("Horário salvo")).toBeVisible();
  ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.startsAt).toBe("2027-01-15T13:00:00.000Z");
  expect(ev.signupsCloseAt).toBe("2027-01-15T11:00:00.000Z"); // fechamento não foi mexido

  // Fechado.
  await transition(page, eventId, "close");
  await page.reload();
  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await saveSchedule(page, { close: "2027-01-15T07:30" });
  await expect(page.getByText("Horário salvo")).toBeVisible();
  ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.signupsCloseAt).toBe("2027-01-15T10:30:00.000Z");
});

test("limpar um horário com 'Sem horário' manda null e a tela diz que não há horário", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "401", `limpa${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Limpa ${run}`);
  const eventId = await createEvent(page, templateId, `Limpa ${run}`, { startsAt: "2027-01-15T12:30:00.000Z", signupsCloseAt: "2027-01-15T11:00:00.000Z" });
  await openEventPanel(page, eventId);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await expect(dialog(page).getByLabel("Início previsto", { exact: true })).toHaveValue(START);
  await dialog(page).getByRole("button", { name: "Sem horário: Início previsto" }).click();
  await dialog(page).getByRole("button", { name: "Salvar horário" }).click();
  await expect(panel(page).getByText("sem horário marcado")).toBeVisible();
  const ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.startsAt).toBeNull();
  expect(ev.signupsCloseAt).toBe("2027-01-15T11:00:00.000Z");
});

test("ordem inválida (fechamento depois do início) trava o salvar com a frase da API", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "402", `ordem${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Ordem ${run}`);
  const eventId = await createEvent(page, templateId, `Ordem ${run}`);
  await openEventPanel(page, eventId);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await dialog(page).getByLabel("Início previsto", { exact: true }).fill(START);
  await dialog(page).getByLabel("Fechamento das inscrições", { exact: true }).fill("2027-01-15T10:30");
  await expect(dialog(page).getByText("As inscrições precisam fechar até o início do evento.")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Salvar horário" })).toBeDisabled();
});

test("inscrição aberta com fechamento já passado avisa antes de salvar", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "403", `aviso${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Aviso ${run}`);
  const eventId = await createEvent(page, templateId, `Aviso ${run}`);
  await transition(page, eventId, "open");
  await openEventPanel(page, eventId);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await dialog(page).getByLabel("Fechamento das inscrições", { exact: true }).fill("2026-12-01T10:00");
  await expect(dialog(page).getByText(/fecham em instantes/)).toBeVisible();
  // O aviso vem antes do salvar: o botão continua livre para quem decide mesmo assim.
  await expect(dialog(page).getByRole("button", { name: "Salvar horário" })).toBeEnabled();
  await dialog(page).getByRole("button", { name: "Voltar" }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("mudança sem nada alterado deixa Salvar desligado", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "404", `semmud${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Sem mudança ${run}`);
  const eventId = await createEvent(page, templateId, `Sem mudança ${run}`, { startsAt: "2027-01-15T12:30:00.000Z" });
  await openEventPanel(page, eventId);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await expect(dialog(page).getByRole("button", { name: "Salvar horário" })).toBeDisabled();
  await expect(dialog(page).getByText("Mude um horário para salvar.")).toBeVisible();
});

test("fechado e reaberto mantém confirmados e espera como estão", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "405", `reabre${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Espera ${run}`);
  const eventId = await createEvent(page, templateId, `Espera ${run}`);
  await transition(page, eventId, "open");
  const tankId = ((await api(page, "GET", `/api/events/${eventId}`)).json.roles as { id: string; name: string }[]).find((r) => r.name === "Tank")!.id;

  const ana = await sessionFor(browser, "406", `ana${run}`);
  const bia = await sessionFor(browser, "407", `bia${run}`);
  expect((await ana.request.post(`/api/events/${eventId}/signups`, { headers: { Origin: ORIGIN }, data: { slotId: tankId } })).status()).toBe(200);
  expect((await bia.request.post(`/api/events/${eventId}/signups`, { headers: { Origin: ORIGIN }, data: { slotId: tankId } })).status()).toBe(200);
  // A API identifica o membro pelo UUID interno: pego o userId pelo nick na lista.
  const snapshot = async () => (await api(page, "GET", `/api/events/${eventId}/signups`)).json as { signups: { userId: string; status: string }[]; members: { userId: string; nick: string }[] };
  const { members } = await snapshot();
  const anaId = members.find((m) => m.nick === `ana${run}`)!.userId;
  const biaId = members.find((m) => m.nick === `bia${run}`)!.userId;
  const statusOf = async (userId: string) => (await snapshot()).signups.find((s) => s.userId === userId)?.status;

  // Ana sai da vaga para a espera. A tela move e promove quem está na espera na hora: Bia vira confirmada.
  expect((await api(page, "PATCH", `/api/events/${eventId}/signups/${anaId}`, { target: "waitlist" })).status).toBe(200);
  expect(await statusOf(biaId)).toBe("confirmed");
  expect(await statusOf(anaId)).toBe("waitlist");
  await transition(page, eventId, "close");

  await openEventPanel(page, eventId);
  await panel(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  await expect(dialog(page).getByRole("heading", { name: `Reabrir inscrições de Espera ${run}?` })).toBeVisible();
  await expect(dialog(page).getByText("Quem está na espera ocupa vaga livre")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  await expect(page.getByText("inscrições abertas de novo")).toBeVisible();

  expect((await api(page, "GET", `/api/events/${eventId}`)).json.status).toBe("open");
  expect(await statusOf(biaId)).toBe("confirmed");
  expect(await statusOf(anaId)).toBe("waitlist");
  await ana.close();
  await bia.close();
});

test("reabrir com início e fechamento já passados pede horário, e só libera quando resolvido", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "408", `passou${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Passou ${run}`);
  const eventId = await createEvent(page, templateId, `Passou ${run}`, { startsAt: "2027-01-15T12:30:00.000Z", signupsCloseAt: "2027-01-15T11:00:00.000Z" });
  await transition(page, eventId, "open");
  await transition(page, eventId, "close");
  // Horários no passado, gravados com o evento fechado (o servidor deixa mudar fechado).
  expect((await api(page, "PATCH", `/api/events/${eventId}/schedule`, { startsAt: "2026-12-01T12:00:00.000Z", signupsCloseAt: "2026-12-01T10:00:00.000Z" })).status).toBe(200);

  await openEventPanel(page, eventId);
  await panel(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  const d = dialog(page);
  await expect(d.getByRole("heading", { name: "Escolha o horário antes de reabrir" })).toBeVisible();
  await expect(d.getByText("O horário de início já passou")).toBeVisible();
  await expect(d.getByText("O fechamento das inscrições já passou")).toBeVisible();
  const confirm = d.getByRole("button", { name: "Reabrir inscrições" });
  await expect(confirm).toBeDisabled();

  await d.getByRole("button", { name: "Sem horário: Início previsto" }).click();
  await expect(confirm).toBeDisabled(); // o fechamento ainda passou
  await d.getByRole("button", { name: "Sem horário: Fechamento das inscrições" }).click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText("inscrições abertas de novo")).toBeVisible();
  const ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.status).toBe("open");
  expect(ev.startsAt).toBeNull();
  expect(ev.signupsCloseAt).toBeNull();
});

test("reabrir com horário que ainda serve: diálogo curto, e Esc não fecha durante a gravação", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "409", `curto${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Curto ${run}`);
  const eventId = await createEvent(page, templateId, `Curto ${run}`, { startsAt: "2027-01-15T12:30:00.000Z" });
  await transition(page, eventId, "open");
  await transition(page, eventId, "close");

  await openEventPanel(page, eventId);
  const reopen = panel(page).getByRole("button", { name: "Reabrir inscrições" });
  await reopen.click();
  const d = dialog(page);
  await expect(d.getByRole("heading", { name: `Reabrir inscrições de Curto ${run}?` })).toBeVisible();
  // Foco inicial previsível: o botão Voltar, nunca a ação que grava.
  await expect(d.getByRole("button", { name: "Voltar" })).toBeFocused();

  // Gravação lenta: Esc não fecha, clicar de novo não manda outra vez.
  let requests = 0;
  await page.route(`**/api/events/${eventId}/reopen`, async (route) => {
    requests += 1;
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await d.getByRole("button", { name: "Reabrir inscrições" }).click();
  await expect(d.getByRole("button", { name: "Reabrindo…" })).toBeDisabled();
  // Gravando: o foco fica no botão (não cai no body) e "Reabrindo…" é anunciado numa região de status.
  await expect(d.getByRole("button", { name: "Reabrindo…" })).toBeFocused();
  await expect(d.getByRole("status")).toHaveText("Reabrindo…");
  await page.keyboard.press("Escape");
  await expect(d).toBeVisible();
  await expect(d.getByRole("button", { name: "Reabrindo…" })).toBeDisabled();
  await expect(page.getByText("inscrições abertas de novo")).toBeVisible();
  expect(requests).toBe(1);
  await page.unroute(`**/api/events/${eventId}/reopen`);
  await expect(d).toHaveCount(0);
  // Volta do foco: o evento abriu, então o botão de reabrir sumiu e o foco cai em Mudar horário.
  await expect(panel(page).getByRole("button", { name: "Mudar horário" })).toBeFocused();
  await shot(page, "reabrir-simples", panel(page));
});

test("erro da API mostra a frase, mantém o formulário e leva o foco para a mensagem", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "410", `erro${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Erro ${run}`);
  const eventId = await createEvent(page, templateId, `Erro ${run}`);
  await openEventPanel(page, eventId);

  const message = "O evento está em andamento: o horário só muda até o evento começar.";
  await page.route(`**/api/events/${eventId}/schedule`, (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message }) }));
  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await saveSchedule(page, { start: START });
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toHaveText(message);
  await expect(alert).toBeFocused();
  await expect(dialog(page).getByLabel("Início previsto", { exact: true })).toHaveValue(START);
  await shot(page, "erro-api", dialog(page));
  await page.unroute(`**/api/events/${eventId}/schedule`);
});

test("evento que mudou de estado com o diálogo aberto desliga o salvar e diz o estado novo", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "411", `mudou${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Mudou ${run}`);
  const eventId = await createEvent(page, templateId, `Mudou ${run}`);
  await transition(page, eventId, "open");
  await openEventPanel(page, eventId);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  await transition(page, eventId, "start");
  await expect(dialog(page).getByText("O evento mudou de com inscrições abertas para em andamento")).toBeVisible({ timeout: 20_000 });
  await expect(dialog(page).getByRole("button", { name: "Salvar horário" })).toBeDisabled();
});

test("caller de outro evento, membro e evento em andamento não veem os botões, e a API recusa", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "412", `dono${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Outro ${run}`);
  const eventId = await createEvent(page, templateId, `Outro ${run}`);
  await transition(page, eventId, "open");

  // Outro caller: vê o evento, mas sem os botões, e a API responde 403.
  const other = await sessionFor(browser, "413", `outro${run}`, ["caller"]);
  const otherPage = await other.newPage();
  await otherPage.goto(`/staff/eventos?evento=${eventId}`);
  await expect(otherPage.locator("section[aria-labelledby='staff-events-detail']")).toBeVisible();
  await expect(otherPage.getByRole("button", { name: "Mudar horário" })).toHaveCount(0);
  await expect(otherPage.getByRole("button", { name: "Reabrir inscrições" })).toHaveCount(0);
  expect((await other.request.patch(`/api/events/${eventId}/schedule`, { headers: { Origin: ORIGIN }, data: { startsAt: null } })).status()).toBe(403);
  await other.close();

  // Membro comum: a API recusa, e a Central nem aparece para ele.
  const member = await sessionFor(browser, "414", `membro${run}`);
  expect((await member.request.patch(`/api/events/${eventId}/schedule`, { headers: { Origin: ORIGIN }, data: { startsAt: null } })).status()).toBe(403);
  expect((await member.request.post(`/api/events/${eventId}/reopen`, { headers: { Origin: ORIGIN }, data: {} })).status()).toBe(403);
  await member.close();

  // Evento em andamento: sem botões para o próprio caller, e 409 dizendo o estado.
  await transition(page, eventId, "start");
  await openEventPanel(page, eventId);
  await expect(panel(page).getByRole("button", { name: "Mudar horário" })).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Reabrir inscrições" })).toHaveCount(0);
  const running = await api(page, "PATCH", `/api/events/${eventId}/schedule`, { startsAt: null });
  expect(running.status).toBe(409);
  expect(running.json.message).toBe("O evento está em andamento: o horário só muda até o evento começar.");
});

test("staff muda o horário de evento de outro caller", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "415", `dono2${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Staff ${run}`);
  const eventId = await createEvent(page, templateId, `Staff ${run}`);
  const staff = await sessionFor(browser, "416", `staff${run}`, ["staff"]);
  const staffPage = await staff.newPage();
  await openEventPanel(staffPage, eventId);
  await staffPage.locator("section[aria-labelledby='staff-events-detail']").getByRole("button", { name: "Mudar horário" }).click();
  await saveSchedule(staffPage, { start: START });
  await expect(staffPage.getByText("Horário salvo")).toBeVisible();
  expect((await api(staffPage, "GET", `/api/events/${eventId}`)).json.startsAt).toBe("2027-01-15T12:30:00.000Z");
  await staff.close();
});

test.describe("fuso do navegador fora de Brasília", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("o horário digitado é o de Brasília, na criação e na edição, mesmo com o navegador em Tóquio", async ({ page, browser }) => {
    const run = `${tag()}${Date.now().toString(36)}`;
    await login(page, "417", `tokyo${run}`, { roles: ["caller"] });
    await createTemplate(browser, run, `Tóquio ${run}`);

    // Criação: 21:00 de Brasília vira 00:00 UTC do dia seguinte, não 21:00 de Tóquio.
    await page.goto("/staff/eventos");
    await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
    await dialog(page).getByRole("button", { name: new RegExp(`Tóquio ${run}`) }).click();
    await dialog(page).getByLabel("Nome do evento").fill(`Tóquio ${run}`);
    await dialog(page).getByLabel("Início previsto", { exact: true }).fill("2027-01-15T21:00");
    await dialog(page).getByRole("button", { name: "Criar evento" }).click();
    await expect(page.getByText("Evento criado")).toBeVisible();
    const created = (await api(page, "GET", "/api/events")).json.events.find((e: { name: string }) => e.name === `Tóquio ${run}`);
    expect(created.startsAt).toBe("2027-01-16T00:00:00.000Z");

    // Edição: o diálogo mostra 21:00, o horário que a pessoa digitou.
    await openEventPanel(page, created.id);
    await panel(page).getByRole("button", { name: "Mudar horário" }).click();
    await expect(dialog(page).getByLabel("Início previsto", { exact: true })).toHaveValue("2027-01-15T21:00");
    await dialog(page).getByRole("button", { name: "Voltar" }).click();
  });
});

test("botões de horário: alvos de 44px no celular, sem rolagem lateral e ação principal acima de Voltar", async ({ page, browser }) => {
  test.skip(test.info().project.name !== "mobile", "medida de celular");
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "418", `mobile${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Mobile ${run}`);
  const eventId = await createEvent(page, templateId, `Mobile ${run}`);
  await openEventPanel(page, eventId);

  const trigger = panel(page).getByRole("button", { name: "Mudar horário" });
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  const d = dialog(page);
  const save = d.getByRole("button", { name: "Salvar horário" });
  const back = d.getByRole("button", { name: "Voltar" });
  expect((await save.boundingBox())!.y).toBeLessThan((await back.boundingBox())!.y);
  // Altura de layout (offsetHeight): o boundingBox pega o zoom de entrada do diálogo e mede 98%.
  const heightOf = (loc: Locator) => loc.evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(await heightOf(back)).toBeGreaterThanOrEqual(44);
  expect(await heightOf(save)).toBeGreaterThanOrEqual(44);
  expect(await heightOf(d.getByRole("button", { name: "Sem horário: Início previsto" }))).toBeGreaterThanOrEqual(44);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, "mudar-horario-vazio", d);
  await back.click();
});

test("reabrir com início passado: digitar horário válido mantém campos e foco, corrige de novo e reabre com o valor certo", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "419", `digita${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Digita ${run}`);
  const eventId = await createEvent(page, templateId, `Digita ${run}`);
  await transition(page, eventId, "open");
  await transition(page, eventId, "close");
  expect((await api(page, "PATCH", `/api/events/${eventId}/schedule`, { startsAt: "2026-12-01T12:00:00.000Z" })).status).toBe(200);

  await openEventPanel(page, eventId);
  await panel(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  const d = dialog(page);
  const starts = d.getByLabel("Início previsto", { exact: true });
  const confirm = d.getByRole("button", { name: "Reabrir inscrições" });
  await expect(starts).toBeFocused();
  await expect(confirm).toBeDisabled();

  // Horário válido: a linha do motivo some, o botão libera, e os campos continuam com o foco.
  await starts.fill("2027-01-16T10:00");
  await expect(starts).toBeFocused();
  await expect(starts).toHaveValue("2027-01-16T10:00");
  await expect(d.getByRole("heading", { name: "Escolha o horário antes de reabrir" })).toBeVisible();
  await expect(d.getByText("O horário não muda")).toHaveCount(0);
  await expect(d.getByText("O horário de início já passou")).toHaveCount(0);
  await expect(confirm).toBeEnabled();

  // Corrige de novo: continua editável, e o valor final é o que vai ao servidor.
  await starts.fill("2027-01-17T10:00");
  await expect(starts).toBeFocused();
  await expect(starts).toHaveValue("2027-01-17T10:00");
  await confirm.click();
  await expect(page.getByText("inscrições abertas de novo")).toBeVisible();
  const ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.status).toBe("open");
  expect(ev.startsAt).toBe("2027-01-17T13:00:00.000Z");
});

test("fechamento passa com o diálogo simples aberto: a recusa da API vira campo, com a frase dela", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "420", `expira${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Expira ${run}`);
  const eventId = await createEvent(page, templateId, `Expira ${run}`);
  await transition(page, eventId, "open");
  await transition(page, eventId, "close");
  // Fechamento daqui a 20 segundos: folga para carregar a tela e abrir o diálogo ainda com horário válido.
  const closesSoon = new Date(Date.now() + 20_000).toISOString();
  expect((await api(page, "PATCH", `/api/events/${eventId}/schedule`, { signupsCloseAt: closesSoon })).status).toBe(200);

  await openEventPanel(page, eventId);
  await panel(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  const d = dialog(page);
  await expect(d.getByRole("heading", { name: `Reabrir inscrições de Expira ${run}?` })).toBeVisible();
  await expect(d.getByLabel("Fechamento das inscrições", { exact: true })).toHaveCount(0);

  // O tempo passa com o diálogo aberto (até o fechamento, mais um pouco); a API recusa e a tela pede horário.
  await page.waitForTimeout(Math.max(0, Date.parse(closesSoon) - Date.now()) + 1_000);
  await d.getByRole("button", { name: "Reabrir inscrições" }).click();
  await expect(d.getByRole("alert")).toHaveText("O fechamento das inscrições já passou: informe um fechamento futuro ou deixe sem horário de fechamento.");
  // A frase da API aparece uma vez: no alerta, nunca também na lista de bloqueios.
  await expect(d.getByText("O fechamento das inscrições já passou: informe um fechamento futuro ou deixe sem horário de fechamento.")).toHaveCount(1);
  await expect(d.getByRole("heading", { name: "Escolha o horário antes de reabrir" })).toBeVisible();
  await expect(d.getByLabel("Fechamento das inscrições", { exact: true })).toBeVisible();
  await expect(d.getByRole("button", { name: "Reabrir inscrições" })).toBeDisabled();

  await d.getByRole("button", { name: "Sem horário: Fechamento das inscrições" }).click();
  await expect(d.getByRole("button", { name: "Reabrir inscrições" })).toBeEnabled();
  await d.getByRole("button", { name: "Reabrir inscrições" }).click();
  await expect(page.getByText("inscrições abertas de novo")).toBeVisible();
  const ev = (await api(page, "GET", `/api/events/${eventId}`)).json;
  expect(ev.status).toBe("open");
  expect(ev.signupsCloseAt).toBeNull();
});

test("diálogo de horário: os dois campos alinhados e o rótulo do fechamento numa linha no desktop", async ({ page, browser }) => {
  test.skip(test.info().project.name !== "desktop", "medida de desktop");
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "421", `alinha${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Alinha ${run}`);
  const eventId = await createEvent(page, templateId, `Alinha ${run}`);
  await openEventPanel(page, eventId);
  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  const d = dialog(page);
  await expect(d.getByLabel("Início previsto", { exact: true })).toBeVisible();
  // As duas medidas saem do mesmo quadro: o diálogo ainda pode estar animando, e medir uma de cada vez pega
  // cada campo numa posição diferente do movimento.
  const closes = await d.getByLabel("Fechamento das inscrições", { exact: true }).elementHandle();
  const gap = await d
    .getByLabel("Início previsto", { exact: true })
    .evaluate((starts, other) => Math.abs(starts.getBoundingClientRect().y - (other as Element).getBoundingClientRect().y), closes);
  expect(gap).toBeLessThanOrEqual(1);
  // Rótulo do fechamento em uma linha: a altura do rótulo não passa de uma linha de texto-sm (20px).
  const label = await d.getByText("Fechamento das inscrições", { exact: true }).evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(label).toBeLessThanOrEqual(20);
});

test("botão Mudar horário no celular: o ícone encosta na margem do texto de cima", async ({ page, browser }) => {
  test.skip(test.info().project.name !== "mobile", "medida de celular");
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "422", `margem${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Margem ${run}`);
  const eventId = await createEvent(page, templateId, `Margem ${run}`);
  await openEventPanel(page, eventId);
  const meta = page.locator("section[aria-labelledby='staff-events-detail'] p").filter({ hasText: "caller" }).first();
  const icon = panel(page).getByRole("button", { name: "Mudar horário" }).locator("svg");
  const metaBox = await meta.boundingBox();
  const iconBox = await icon.boundingBox();
  expect(Math.abs(iconBox!.x - metaBox!.x)).toBeLessThanOrEqual(1);
});

/** Escritas na API de eventos (PATCH/POST) feitas pela página, contadas para provar que nenhuma saiu. */
function countWrites(page: Page): () => number {
  let n = 0;
  page.on("request", (r) => {
    if (["PATCH", "POST"].includes(r.method()) && /\/api\/events/.test(r.url())) n += 1;
  });
  return () => n;
}

const partialDay = (loc: Locator) => loc.evaluate((el) => (el as HTMLInputElement).validity.badInput);

test("Mudar horário: data apagada pelo teclado não manda nada, e o horário do servidor segue igual", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "423", `parcial${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `Parcial ${run}`);
  const eventId = await createEvent(page, templateId, `Parcial ${run}`, { startsAt: "2027-01-15T12:30:00.000Z" });
  await openEventPanel(page, eventId);
  const writes = countWrites(page);

  await panel(page).getByRole("button", { name: "Mudar horário" }).click();
  const d = dialog(page);
  const starts = d.getByLabel("Início previsto", { exact: true });
  await expect(starts).toHaveValue(START_NOW_09_30);
  // Teclado de verdade: o campo abre no dia; Backspace apaga só o dia, e o navegador fica com data incompleta.
  await starts.focus();
  await page.keyboard.press("Backspace");
  expect(await partialDay(starts)).toBe(true);
  await expect(d.getByText("Complete a data e a hora, ou use Sem horário")).toBeVisible();
  await expect(starts).toHaveAttribute("aria-invalid", "true");
  await expect(starts).toBeFocused();
  await expect(d.getByRole("button", { name: "Salvar horário" })).toHaveAttribute("aria-disabled", "true");
  await expect(d.getByRole("button", { name: "Salvar horário" })).toHaveAccessibleDescription("Corrija o horário incompleto para salvar.");

  // Enter e clique em Salvar: nada sai.
  await page.keyboard.press("Enter");
  await d.getByRole("button", { name: "Salvar horário" }).click({ force: true });
  await page.waitForTimeout(600);
  expect(writes()).toBe(0);
  expect((await api(page, "GET", `/api/events/${eventId}`)).json.startsAt).toBe("2027-01-15T12:30:00.000Z");

  // Sem horário limpa também o texto parcial que o navegador ainda mostra.
  await d.getByRole("button", { name: "Sem horário: Início previsto" }).click();
  expect(await partialDay(starts)).toBe(false);
  await expect(starts).toHaveValue("");
  await expect(d.getByText("Complete a data e a hora, ou use Sem horário")).toHaveCount(0);
});

test("Reabrir: data apagada pelo teclado não reabre nem manda POST, e o servidor segue fechado", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "424", `parcialR${run}`, { roles: ["caller"] });
  const templateId = await createTemplate(browser, run, `ParcialR ${run}`);
  const eventId = await createEvent(page, templateId, `ParcialR ${run}`);
  await transition(page, eventId, "open");
  await transition(page, eventId, "close");
  expect((await api(page, "PATCH", `/api/events/${eventId}/schedule`, { startsAt: "2026-12-01T12:00:00.000Z" })).status).toBe(200);
  await openEventPanel(page, eventId);
  const writes = countWrites(page);

  await panel(page).getByRole("button", { name: "Reabrir inscrições" }).click();
  const d = dialog(page);
  const starts = d.getByLabel("Início previsto", { exact: true });
  await starts.focus();
  await page.keyboard.press("Backspace");
  await expect(d.getByText("Complete a data e a hora, ou use Sem horário")).toBeVisible();
  await expect(d.getByRole("button", { name: "Reabrir inscrições" })).toHaveAttribute("aria-disabled", "true");
  await expect(d.getByRole("button", { name: "Reabrir inscrições" })).toHaveAccessibleDescription("Corrija o horário incompleto para reabrir.");
  await page.keyboard.press("Enter");
  await d.getByRole("button", { name: "Reabrir inscrições" }).click({ force: true });
  await page.waitForTimeout(600);
  expect(writes()).toBe(0);
  expect((await api(page, "GET", `/api/events/${eventId}`)).json.status).toBe("closed");
});

test("Criar evento: data de início apagada pelo teclado não cria o evento", async ({ page, browser }) => {
  const run = `${tag()}${Date.now().toString(36)}`;
  await login(page, "425", `parcialC${run}`, { roles: ["caller"] });
  await createTemplate(browser, run, `ParcialC ${run}`);
  // Conta só o evento desta execução: outros testes gravam no mesmo banco em paralelo.
  const mine = async () => ((await api(page, "GET", "/api/events")).json.events as { name: string }[]).filter((e) => e.name === `ParcialC ${run}`).length;
  const writes = countWrites(page);

  await page.goto("/staff/eventos");
  await page.getByRole("button", { name: "Criar evento", exact: true }).first().click();
  const d = dialog(page);
  await d.getByRole("button", { name: new RegExp(`ParcialC ${run}`) }).click();
  await d.getByLabel("Nome do evento").fill(`ParcialC ${run}`);
  const starts = d.getByLabel("Início previsto", { exact: true });
  await starts.fill("2027-01-15T21:00");
  await starts.focus();
  await page.keyboard.press("Backspace");
  await expect(d.getByText("Complete a data e a hora, ou use Sem horário")).toBeVisible();
  await page.keyboard.press("Enter");
  await d.getByRole("button", { name: "Criar evento" }).click({ force: true });
  await page.waitForTimeout(600);
  expect(writes()).toBe(0);
  expect(await mine()).toBe(0);
});
