import { expect, test, type Page } from "@playwright/test";
import { login, ORIGIN, snap } from "./session";

/**
 * Copiar `/invite Nick` e o nick na lista de inscritos da Central (TASK-119, NJ4), ponta a ponta. A área de
 * transferência é lida de verdade: o contexto ganha a permissão de leitura e escrita do Chromium.
 *
 * O setup vai por API (template, evento, inscrições), e as asserções são na tela. Índices de login: `<teste><n>`,
 * com n 0 = staff, 1 = dono (caller), 2 em diante = inscritos. Nick do jogo é único no banco, então o de 16
 * letras e o curto saem aleatórios a cada rodada.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const isMobile = () => test.info().project.name === "mobile";
const RUN = Date.now().toString(36);
/** Nome do Discord (aparece quando não há nick aprovado): leva o projeto e a rodada. */
const discordName = (name: string): string => `${name}${tag()}${RUN}`;
const idx = (testNo: number, n: number): string => `${testNo}${n}`;

/** Nick do jogo de 16 letras, aleatório: é único no banco, então não colide com rodadas anteriores. */
function longGameNick(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const body = Array.from({ length: 15 }, () => letters[Math.floor(Math.random() * letters.length)]).join("");
  return `Q${body}`;
}
/** Nick do jogo curto, com a grafia que o teste confere (maiúsculas e minúsculas misturadas). */
const shortGameNick = (): string => `Curto${tag()}${Math.floor(Math.random() * 1_000_000)}`;

interface Seat {
  /** Índice de login dentro do teste (a partir de 2). */
  n: number;
  /** Nome do Discord, usado quando não há nick aprovado. */
  name: string;
  /** Nick do jogo aprovado; ausente = sem nick. */
  gameNick?: string;
  slot: "Tank" | "Healer";
}

/**
 * Template com Tank (1 vaga) e Healer (2), evento aberto e com as inscrições. Com `running`, fecha e inicia
 * o evento. Termina logado como o dono, com a Central pronta para abrir.
 */
async function eventWithSeats(page: Page, testNo: number, seats: Seat[], running = false): Promise<{ eventId: string; eventName: string }> {
  await login(page, idx(testNo, 0), discordName("staff"), { roles: ["staff"] });
  let { roles } = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  for (const name of ["Tank", "Healer"]) {
    if (roles.some((r) => r.name === name)) continue;
    const created = await page.request.post("/api/event-roles", { headers: { Origin: ORIGIN }, data: { name, description: null } });
    expect(created.status()).toBe(201);
  }
  roles = ((await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] }).roles;
  const template = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: {
      name: `Copia ${RUN}${tag()}${testNo}`,
      description: null,
      minPartySize: 1,
      maxPartySize: 3,
      active: true,
      roles: [
        { roleId: roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: "0", buffunfaMax: "0" },
        { roleId: roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: "0", buffunfaMax: "0" },
      ],
    },
  });
  expect(template.status()).toBe(201);
  const templateId = ((await template.json()) as { id: string }).id;

  await login(page, idx(testNo, 1), discordName("owner"), { roles: ["caller"] });
  const eventName = `Copia ${RUN}${tag()}${testNo}`;
  const created = await page.request.post("/api/events", {
    headers: { Origin: ORIGIN },
    data: { templateId, name: eventName, description: null, startsAt: null, signupsCloseAt: null },
  });
  expect(created.status()).toBe(201);
  const event = (await created.json()) as { id: string; roles: { id: string; name: string }[] };
  await transition(page, event.id, "open");

  for (const seat of seats) {
    await login(page, idx(testNo, seat.n), discordName(seat.name), { gameNick: seat.gameNick });
    const slotId = event.roles.find((r) => r.name === seat.slot)!.id;
    const joined = await page.request.post(`/api/events/${event.id}/signups`, { headers: { Origin: ORIGIN }, data: { slotId } });
    expect(joined.status()).toBe(200);
  }

  await login(page, idx(testNo, 1), discordName("owner"), { roles: ["caller"] });
  if (running) {
    await transition(page, event.id, "close");
    await transition(page, event.id, "start");
  }
  return { eventId: event.id, eventName };
}

async function transition(page: Page, eventId: string, action: string): Promise<void> {
  const res = await page.request.post(`/api/events/${eventId}/transitions/${action}`, { headers: { Origin: ORIGIN }, data: {} });
  expect(res.status(), `transição ${action}`).toBe(200);
}

/** Abre a Central e seleciona o evento; devolve a região de detalhe dele. */
async function openEvent(page: Page, eventName: string) {
  await page.goto("/staff/eventos");
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  return page.getByRole("region", { name: eventName });
}

/** Texto que está na área de transferência do navegador agora. */
const clipboardText = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

/** Nenhuma rolagem horizontal: a linha com nick longo não estoura a tela. */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflows).toBe(false);
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
});

test("copia /invite com o nick exato, marca quem foi, sobrevive à atualização e limpa (AC#1 a AC#4)", async ({ page }) => {
  test.setTimeout(150_000);
  const short = shortGameNick();
  const long = longGameNick();
  const waiting = longGameNick();
  const { eventId, eventName } = await eventWithSeats(page, 1, [
    { n: 2, name: "tankCurto", gameNick: short, slot: "Tank" },
    { n: 3, name: "healerLongo", gameNick: long, slot: "Healer" },
    { n: 4, name: "tankEspera", gameNick: waiting, slot: "Tank" },
    { n: 5, name: "semNick", slot: "Healer" },
  ]);
  const detail = await openEvent(page, eventName);

  const copyShort = detail.getByRole("button", { name: `Copiar /invite de ${short}`, exact: true });
  const copyLong = detail.getByRole("button", { name: `Copiar /invite de ${long}`, exact: true });
  const copyWaiting = detail.getByRole("button", { name: `Copiar /invite de ${waiting}`, exact: true });
  await expect(copyShort).toContainText("/invite");
  if (isMobile()) {
    // Alvo de toque: o botão `/invite` tem 44px de altura no celular (regra do painel).
    expect((await copyShort.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  // Confirmado e espera: a grafia sai exata, sem espaço no fim, e a linha ganha a marca.
  await copyShort.click();
  await expect(copyShort).toContainText("copiado");
  expect(await clipboardText(page)).toBe(`/invite ${short}`);
  await expect(page.locator('[aria-live="polite"]', { hasText: `Copiado: /invite ${short}` })).toHaveCount(1);

  await copyLong.click();
  expect(await clipboardText(page)).toBe(`/invite ${long}`);
  await expect(copyLong).toContainText("copiado");
  await expectNoHorizontalOverflow(page);
  await snap(page, `copiar-comando-${tag()}`);

  // Quem não tem nick aprovado não tem botão de cópia: a linha diz o motivo, e nunca copia o nome do Discord.
  await expect(detail.getByText("sem nick", { exact: true })).toHaveCount(1);
  await expect(detail.getByRole("button", { name: new RegExp(`Copiar /invite de ${discordName("semNick")}`) })).toHaveCount(0);

  // Copiar só o nick: copia o nick puro e não marca como convidado (quem ainda não foi copiado segue igual).
  await detail.getByRole("button", { name: `Copiar o nick ${waiting}`, exact: true }).click();
  expect(await clipboardText(page)).toBe(waiting);
  await expect(copyWaiting).toContainText("/invite");
  await expect(copyWaiting).not.toContainText("copiado");
  await copyWaiting.click();
  expect(await clipboardText(page)).toBe(`/invite ${waiting}`);
  await expect(copyWaiting).toContainText("copiado");

  // A lista atualiza sozinha a cada 10s: a marca precisa sobreviver a pelo menos uma atualização.
  await page.waitForResponse((r) => r.url().includes(`/api/events/${eventId}/signups`) && r.request().method() === "GET", { timeout: 20_000 });
  await expect(copyShort).toContainText("copiado");
  await expect(copyLong).toContainText("copiado");
  await expect(copyWaiting).toContainText("copiado");

  // A faixa conta quem já foi e não muda de altura ao marcar: a linha seguinte não foge do clique.
  await expect(detail.getByText(/^\/invite: 3 de 3 copiados$/)).toBeVisible();
  const marked = (await copyShort.boundingBox())!.y;
  // Limpar marcas devolve a linha ao estado de antes da cópia.
  await detail.getByRole("button", { name: "Limpar marcas", exact: true }).click();
  await expect(copyShort).toContainText("/invite");
  await expect(copyShort).not.toContainText("copiado");
  await expect(detail.getByRole("button", { name: "Limpar marcas", exact: true })).toHaveCount(0);
  expect((await copyShort.boundingBox())!.y).toBeCloseTo(marked, 0);
});

test("com o evento em andamento, a linha da lista também copia e marca (AC#1, AC#2)", async ({ page }) => {
  test.setTimeout(150_000);
  const long = longGameNick();
  const { eventName } = await eventWithSeats(
    page,
    2,
    [
      { n: 2, name: "tankRun", gameNick: shortGameNick(), slot: "Tank" },
      { n: 3, name: "healerRun", gameNick: long, slot: "Healer" },
      { n: 4, name: "semNickRun", slot: "Healer" },
    ],
    true,
  );
  const detail = await openEvent(page, eventName);
  const copyLong = detail.getByRole("button", { name: `Copiar /invite de ${long}`, exact: true });
  await expect(copyLong).toBeVisible();
  await copyLong.click();
  expect(await clipboardText(page)).toBe(`/invite ${long}`);
  await expect(copyLong).toContainText("copiado");
  await expect(detail.getByText("sem nick", { exact: true })).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
  await snap(page, `copiar-comando-em-andamento-${tag()}`);
});

test("cópia recusada: a tela avisa e mostra o comando num campo já selecionado (AC#5)", async ({ page }) => {
  test.setTimeout(150_000);
  const short = shortGameNick();
  const { eventName } = await eventWithSeats(page, 3, [{ n: 2, name: "tankNega", gameNick: short, slot: "Tank" }], true);
  // O navegador recusa as duas vias: a API de área de transferência e o comando de cópia por seleção.
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("negado"));
    document.execCommand = () => false;
  });
  const detail = await openEvent(page, eventName);
  const copy = detail.getByRole("button", { name: `Copiar /invite de ${short}`, exact: true });
  await copy.click();

  const failure = page.getByRole("dialog", { name: "Não consegui copiar sozinho" });
  await expect(failure).toBeVisible();
  const field = failure.getByRole("textbox", { name: "Texto para copiar à mão" });
  await expect(field).toHaveValue(`/invite ${short}`);
  await expect(field).toBeFocused();
  // Selecionado por inteiro: uma tecla de copiar basta.
  expect(await field.evaluate((el: HTMLInputElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length)).toBe(true);
  await snap(page, `copia-recusada-${tag()}`);
  await failure.getByRole("button", { name: "Fechar", exact: true }).first().click();
  await expect(failure).toHaveCount(0);
  // Recusa não marca ninguém como copiado.
  await expect(copy).toContainText("/invite");
  await expect(copy).not.toContainText("copiado");
});
