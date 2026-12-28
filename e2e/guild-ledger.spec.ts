import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { login, ORIGIN, snap } from "./session";

/**
 * Extrato da guilda (TASK-099): a staff vê leva, estorno e Buffunfa numa lista só, filtra, recarrega sem perder
 * o filtro, vai e volta entre o evento e o extrato, abre o original de um estorno e baixa o CSV com as mesmas
 * linhas da tela. Membro e caller não veem o item nem abrem a rota.
 *
 * Screenshots: com `E2E_SHOTS_DIR`, cada estado sai em 1440 e 390 nesse diretório.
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

/** Espera as animações finitas acabarem, para a foto não sair translúcida (o spinner é infinito e fica de fora). */
const settle = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );

/** Foto no tamanho pedido, só a área visível, com o estado já assentado. */
async function shot(page: Page, name: string, width: number) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width, height: 900 });
  await settle(page);
  // Foto só do que a revisão usa: desktop em 1440 e celular em 390.
  const naMedida = (test.info().project.name === "mobile") === (width < 768);
  if (shotsDir && naMedida) await page.screenshot({ path: join(shotsDir, `${name}-${width}.png`) });
  await page.setViewportSize(before);
}

/** No celular os filtros ficam recolhidos: abre o painel se ainda não estiver aberto. */
async function abrirFiltros(page: Page) {
  // No desktop o painel já está aberto e o botão nem existe na tela.
  if ((page.viewportSize()?.width ?? 1280) >= 768) return;
  const toggle = page.getByRole("button", { name: /^Filtros/ });
  await expect(toggle).toBeVisible();
  // Repete o clique até abrir: um clique dado antes do React ligar o handler se perde.
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }).toPass();
}

/** Espera a lista assentar: sem esqueleto e com a tabela ou um estado vazio/erro na tela. */
async function esperarCarga(page: Page) {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

const linhas = (page: Page) => page.locator("tbody tr");

/** Tema do app fica no localStorage; recarrega para aplicar. Padrão é o escuro. */
async function setTema(page: Page, tema: "light" | "dark") {
  await page.evaluate((valor) => localStorage.setItem("albion-hub:theme", valor), tema);
  await page.reload();
  await esperarCarga(page);
}

/** Abre um menu da barra (desktop) ou o painel "Filtros" (celular). Repete até o gatilho marcar aberto. */
async function openMenu(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? 1280) < 768) return abrirFiltros(page);
  const trigger = page.getByRole("button", { name: new RegExp(`^${name}`) }).first();
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }).toPass();
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

async function pessoa(page: Page, username: string) {
  await openMenu(page, "Pessoa");
  await page.getByRole("textbox", { name: "Buscar membro" }).fill(username);
  await page.locator("ul button").filter({ hasText: username }).first().click();
  await esperarCarga(page);
}

async function evento(page: Page, name: string) {
  await openMenu(page, "Evento");
  await page.getByRole("textbox", { name: "Buscar evento" }).fill(name);
  await page.locator("ul button").filter({ hasText: name }).first().click();
  await esperarCarga(page);
}

/** Tipo: checkbox no menu (desktop) ou chip (celular). Mesmo nome acessível nos dois. */
async function tipo(page: Page, label: string) {
  await openMenu(page, "Tipo");
  if (isMobile(page)) await page.getByRole("button", { name: label, exact: true }).click();
  else {
    await page.getByRole("checkbox", { name: label, exact: true }).click();
    // Fecha o menu como o usuário faria: o popover cobre a tabela enquanto está aberto.
    await page.keyboard.press("Escape");
  }
  await esperarCarga(page);
}

/** Abre o Acerto de um evento pela Central (mesmo caminho da spec de estorno de leva). */
async function openAcerto(page: Page, eventName: string) {
  await page.goto("/staff/eventos");
  const list = page.getByRole("region", { name: "Eventos", exact: true });
  await list.getByRole("button", { name: new RegExp(eventName) }).click();
  const panel = page.getByRole("region", { name: eventName });
  await panel.getByRole("tab", { name: "Acerto" }).click();
  return panel.getByRole("region", { name: "Loot split" });
}

/** Data de hoje em Brasília, do jeito que o filtro de período manda para a API. */
const hojeBrasilia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

test("staff vê o extrato da guilda: leva e estorno, filtros na URL, recarregar, evento e estorno ligados, e CSV com as mesmas linhas (TASK-099)", async ({ page }) => {
  test.setTimeout(300_000);
  const run = `${tag()}g${Date.now().toString(36)}`;
  const eventName = `Extrato ${run}`;
  const [staffName, callerName, anaName, biaName, cidaName, bufName] = [`staffGl${run}`, `callerGl${run}`, `anaGl${run}`, `biaGl${run}`, `cidaGl${run}`, `bufGl${run}`];
  const as = {
    staff: () => login(page, "961", staffName, { roles: ["staff"] }),
    caller: () => login(page, "962", callerName, { roles: ["caller"] }),
    ana: () => login(page, "963", anaName),
    bia: () => login(page, "964", biaName),
    cida: () => login(page, "965", cidaName),
    buf: () => login(page, "966", bufName, { ledger: [{ amount: "340", currency: "buffunfa", kind: "adjustment", memo: `Buffunfa ${run}` }] }),
  };

  // A conta com Buffunfa entra antes da leva, para aparecer na busca de pessoa da staff.
  await as.buf();

  // Leva de 3.000.000 entre três pessoas, confirmada, e estornada pela staff: deixa 3 pagamentos e 3 estornos no evento.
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
  const draft = (await (await page.request.get(`/api/events/${event.id}/splits`)).json()) as { splits: { id: string }[] };
  await post(page, `/api/events/${event.id}/splits/${draft.splits[0]!.id}/confirm`, { paidInGameLineIds: [] });
  await as.staff();
  await post(page, `/api/events/${event.id}/splits/${draft.splits[0]!.id}/reversals`, { reason: "loot contado errado" });

  // 1. A lista: a staff abre o extrato e vê o item no menu de Gestão.
  await page.goto("/staff/extrato");
  await expect(page.getByRole("heading", { name: "Extrato da guilda" })).toBeVisible();
  await esperarCarga(page);
  await expect(page.getByRole("link", { name: "Extrato da guilda" }).first()).toBeVisible();

  // 2. Pessoa: Bia tem o pagamento e o estorno da leva, e nada de outra pessoa.
  await pessoa(page, biaName);
  await expect(page).toHaveURL(/userId=/);
  // A lista antiga some quando a resposta filtrada chega: espera até que todas as linhas sejam da Bia.
  await expect(async () => {
    const todas = await linhas(page).count();
    expect(todas).toBeGreaterThan(0);
    expect(await linhas(page).filter({ hasText: biaName }).count()).toBe(todas);
  }).toPass();
  await evento(page, eventName);
  await expect(linhas(page)).toHaveCount(2);
  await expect(page.getByRole("table")).toContainText(eventName);

  // 3. Tipo: só estornos da leva (vários tipos viram vários `kind` na URL).
  await tipo(page, "Pagamento de split");
  await expect(page).toHaveURL(/kind=split_payout/);
  await expect(linhas(page)).toHaveCount(1);
  await tipo(page, "Pagamento de split");
  await expect(page).not.toHaveURL(/kind=/);
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page).toHaveURL(/^[^?]*$/);

  // 4. Moeda e vazio com filtro: a leva é prata, então Buffunfa com o evento não acha nada e oferece limpar.
  await evento(page, eventName);
  await abrirFiltros(page);
  await page.getByRole("button", { name: "Buffunfa", exact: true }).click();
  await esperarCarga(page);
  await expect(page.getByText("Nenhum lançamento com esses filtros.")).toBeVisible();
  // No celular o painel aberto empurra o estado vazio para fora da tela: recolhe antes da foto.
  if (isMobile(page)) await page.getByRole("button", { name: /^Filtros/ }).click();
  await shot(page, `guild-vazio-com-filtro-${tag()}`, 1440);
  await shot(page, `guild-vazio-com-filtro-${tag()}`, 390);
  await page.getByRole("button", { name: "Limpar filtros" }).first().click();
  await esperarCarga(page);
  await pessoa(page, bufName);
  await abrirFiltros(page);
  await page.getByRole("button", { name: "Buffunfa", exact: true }).click();
  await expect(page).toHaveURL(/currency=buffunfa/);
  await expect(linhas(page)).toHaveCount(1);
  await expect(page.getByRole("table")).toContainText("Buffunfa");
  await page.getByRole("button", { name: "Limpar filtros" }).first().click();
  await esperarCarga(page);

  // 5. Período: "Hoje" cobre a leva de agora, e a data fica na URL no dia de Brasília.
  await evento(page, eventName);
  await openMenu(page, "Período");
  await page.getByRole("button", { name: "Hoje", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`from=${hojeBrasilia()}`));
  await expect(page).toHaveURL(new RegExp(`to=${hojeBrasilia()}`));
  await expect(linhas(page)).toHaveCount(6);

  // 6. Recarregar mantém o filtro: a URL, o evento escolhido e as seis linhas voltam iguais.
  const url = page.url();
  await page.reload();
  await esperarCarga(page);
  expect(page.url()).toBe(url);
  await expect(linhas(page)).toHaveCount(6);
  await abrirFiltros(page);
  await expect(page.getByText(eventName).first()).toBeVisible();

  // 7. Estorno e original: o link do estorno rola até o original e o destaca.
  await page.locator("tbody tr").filter({ hasText: "Estorno ·" }).first().getByRole("button", { name: "ver original" }).click();
  await expect(page.locator('[data-highlighted="true"]')).toHaveCount(1);
  await expect(page.locator('[data-highlighted="true"]')).toContainText("Pagamento de split");

  // 8. Original fora da lista: filtrando só os estornos, o link abre o detalhe com os dados do original.
  await tipo(page, "Estorno");
  await expect(linhas(page)).toHaveCount(3);
  await page.locator("tbody tr").first().getByRole("button", { name: "ver original" }).click();
  const detalhe = page.getByRole("dialog");
  await expect(detalhe.getByRole("heading", { name: "Lançamento" })).toBeVisible();
  await expect(detalhe.getByText("Pagamento de split").first()).toBeVisible();
  await expect(detalhe.getByText(/Pessoa/)).toBeVisible();
  // "ver estorno" dentro do diálogo troca o lançamento; "Voltar" devolve ao original.
  await detalhe.getByRole("button", { name: "ver estorno" }).click();
  await expect(detalhe.getByRole("button", { name: "ver original" })).toBeVisible();
  await detalhe.getByRole("button", { name: "Voltar" }).click();
  await expect(detalhe.getByRole("button", { name: "ver estorno" })).toBeVisible();
  await expect(detalhe.getByText("Dados completos deste lançamento.")).toBeVisible();
  await shot(page, `guild-detalhe-estorno-${tag()}`, 1440);
  await shot(page, `guild-detalhe-estorno-${tag()}`, 390);
  await page.keyboard.press("Escape");
  await expect(detalhe).toBeHidden();
  // Rótulo do tipo diz o que está aplicado: "Tipo: Estorno", e "+1" quando entra mais um.
  if (!isMobile(page)) {
    await expect(page.getByRole("button", { name: "Tipo: Estorno", exact: true })).toBeVisible();
    await openMenu(page, "Tipo");
    await page.getByRole("checkbox", { name: "Saque", exact: true }).click();
    await expect(page.getByRole("button", { name: "Tipo: Estorno +1", exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: "Saque", exact: true }).click();
    await page.keyboard.press("Escape");
  }

  // 9. CSV: baixa com os mesmos filtros (evento, hoje e só estornos) e as mesmas três linhas da tela.
  const botao = page.getByRole("button", { name: "Exportar CSV" });
  await expect(botao).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent("download"), botao.click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const csv = (await readFile((await download.path())!, "utf8")).replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
  expect(csv).toHaveLength(1 + 3);
  expect(csv.slice(1).every((line) => line.includes("loot contado errado") && line.includes(eventName))).toBe(true);

  // 10. Ida e volta: o evento da linha abre a Central já naquele evento; o Acerto leva de volta ao extrato filtrado.
  await page.goto(`/staff/extrato?eventId=${event.id}`);
  await esperarCarga(page);
  await page.locator("tbody a:visible").filter({ hasText: eventName }).first().click();
  await expect(page).toHaveURL(new RegExp(`/staff/eventos\\?evento=${event.id}`));
  await expect(page.getByRole("region", { name: eventName })).toBeVisible();
  await expect(page.getByText("Este evento não está na lista.")).toHaveCount(0);
  const acerto = await openAcerto(page, eventName);
  await expect(acerto).toBeVisible();
  await shot(page, `guild-acerto-link-${tag()}`, 1440);
  await shot(page, `guild-acerto-link-${tag()}`, 390);
  await page.getByRole("link", { name: "Ver lançamentos deste evento" }).click();
  await expect(page).toHaveURL(new RegExp(`/staff/extrato\\?eventId=${event.id}`));
  await expect(linhas(page)).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Limpar filtros" }).first()).toBeVisible();

  // Fotos da revisão (só com E2E_SHOTS_DIR): lista sem filtro com tipos variados, menus abertos e tema claro.
  if (shotsDir) {
    await login(page, "969", `variados${run}`, {
      ledger: [
        { amount: "1000", kind: "split_payout", memo: `Pagamento do split ${run}` },
        { amount: "-50", kind: "split_fee", memo: `Taxa do split ${run}` },
        { amount: "-400", kind: "withdrawal", memo: `Saque ${run}` },
        { amount: "90", currency: "buffunfa", kind: "adjustment", memo: `Buffunfa ${run}` },
        { amount: "5", kind: "adjustment", memo: `Descrição longa de propósito para conferir o corte da linha e o ver detalhes ${run} com um fim que só aparece no diálogo` },
      ],
    });
    await as.staff();
    await page.goto("/staff/extrato");
    await esperarCarga(page);
    await shot(page, `guild-lista-escura-${tag()}`, 1440);
    await shot(page, `guild-lista-escura-${tag()}`, 390);
    if (!isMobile(page)) {
      for (const [menu, nome] of [
        ["Pessoa", "pessoa"],
        ["Tipo", "tipo"],
        ["Período", "periodo"],
        ["Evento", "evento"],
      ] as const) {
        await openMenu(page, menu);
        await shot(page, `guild-menu-${nome}-${tag()}`, 1440);
        await page.keyboard.press("Escape");
      }
    }
    // Estornos no celular e no desktop: filtra por Estorno e fotografa a lista com as linhas de estorno.
    await tipo(page, "Estorno");
    await shot(page, `guild-lista-estornos-${tag()}`, 1440);
    // No celular o painel aberto empurra a lista para fora da tela: recolhe antes da foto.
    if (isMobile(page)) await page.getByRole("button", { name: /^Filtros/ }).click();
    await shot(page, `guild-lista-estornos-${tag()}`, 390);
    if (isMobile(page)) await abrirFiltros(page);
    await tipo(page, "Estorno");
    await setTema(page, "light");
    await shot(page, `guild-lista-clara-${tag()}`, 1440);
    await shot(page, `guild-lista-clara-${tag()}`, 390);
    // Carteira do membro no claro: usa as mesmas abas e tokens.
    await login(page, "969", `variados${run}`);
    await page.goto("/carteira");
    await esperarCarga(page);
    await shot(page, `guild-carteira-clara-${tag()}`, 1440);
    await shot(page, `guild-carteira-clara-${tag()}`, 390);
    await setTema(page, "dark");
    // Volta à staff e ao extrato para o passo 11 (a sessão de membro não lê o extrato).
    await as.staff();
    await page.goto("/staff/extrato");
    await esperarCarga(page);
  }

  // 11. Lista cheia, com o painel de filtros aberto: a foto que a revisão visual usa.
  await shot(page, `guild-lista-cheia-${tag()}`, 1440);
  await shot(page, `guild-lista-cheia-${tag()}`, 390);
  await abrirFiltros(page);
  await shot(page, `guild-filtros-abertos-${tag()}`, 390);
  if (test.info().project.name === "mobile") {
    // 390px: a página não rola para o lado, e o botão de filtros tem alvo de 44px.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    const alvo = await page.getByRole("button", { name: /^Filtros/ }).boundingBox();
    expect(alvo!.height).toBeGreaterThanOrEqual(44);
  }

  // 12. Sem o link na Central para quem não lê qualquer carteira: o caller dono do evento não vê "Ver lançamentos".
  await as.caller();
  const acertoDoCaller = await openAcerto(page, eventName);
  await expect(acertoDoCaller).toBeVisible();
  await expect(page.getByRole("link", { name: "Ver lançamentos deste evento" })).toHaveCount(0);
  await snap(page, "guild-acerto-caller");
});

/** Quem não lê qualquer carteira: sem o item no menu, rota com acesso negado e API com 403 (JSON e CSV). */
async function semAcessoAoExtrato(page: Page) {
  await page.goto("/carteira");
  await expect(page).toHaveURL(/\/carteira/);
  await expect(page.getByRole("link", { name: "Extrato da guilda" })).toHaveCount(0);
  await page.goto("/staff/extrato");
  await expect(page.getByText("Acesso negado")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Extrato da guilda" })).toHaveCount(0);
  expect((await page.request.get("/api/admin/ledger")).status()).toBe(403);
  expect((await page.request.get("/api/admin/ledger.csv")).status()).toBe(403);
}

test("membro e caller não veem o item de Gestão e levam acesso negado na rota e na API (TASK-099)", async ({ page }) => {
  const run = `${tag()}h${Date.now().toString(36)}`;
  await login(page, "971", `callerAc${run}`, { roles: ["caller"] });
  await semAcessoAoExtrato(page);
  await login(page, "972", `membroAc${run}`);
  await semAcessoAoExtrato(page);
});

test("estados do extrato: filtro inválido com a mensagem da API, erro com tentar de novo, carregar mais sem perder a lista (TASK-099)", async ({ page }) => {
  test.setTimeout(240_000);
  const run = `${tag()}e${Date.now().toString(36)}`;
  // O dev-login aceita até 50 lançamentos por chamada; o mesmo id chamado de novo soma mais um lote.
  const lote = (de: number, ate: number) => Array.from({ length: ate - de }, (_, i) => ({ amount: "1", kind: "adjustment" as const, memo: `lote ${run} ${de + i}` }));
  await login(page, "973", `muitosEs${run}`, { ledger: lote(0, 50) });
  await login(page, "973", `muitosEs${run}`, { ledger: lote(50, 51) });
  await login(page, "974", `staffEs${run}`, { roles: ["staff"] });

  // Parâmetro inválido na URL: a mensagem da API aparece, com a saída "Limpar filtros", sem tela quebrada.
  await page.goto("/staff/extrato?currency=dolar");
  await expect(page.getByRole("alert")).toContainText("Moeda inválida");
  await page.getByRole("button", { name: "Limpar filtros" }).first().click();
  await expect(page).toHaveURL(/^[^?]*$/);
  await esperarCarga(page);
  await expect(page.getByRole("alert")).toHaveCount(0);

  // Erro da carga: "Tentar de novo" refaz e a lista aparece.
  let hits = 0;
  const listagem = (url: URL) => url.pathname === "/api/admin/ledger";
  await page.route(listagem, async (route) => {
    hits += 1;
    if (hits === 1) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha de propósito" }) });
    return route.continue();
  });
  await page.goto("/staff/extrato");
  await expect(page.getByRole("alert")).toContainText("Falha de propósito");
  await shot(page, `guild-erro-${tag()}`, 1440);
  await shot(page, `guild-erro-${tag()}`, 390);
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await esperarCarga(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.unroute(listagem);

  // Carregar mais: 51 lançamentos da mesma pessoa, 50 numa página e 1 na outra. Erro na segunda não apaga a primeira.
  await page.goto("/staff/extrato");
  await abrirFiltros(page);
  await pessoa(page, `muitosEs${run}`);
  await expect(linhas(page)).toHaveCount(50);
  let maisHits = 0;
  const proximaPagina = (url: URL) => url.pathname === "/api/admin/ledger" && url.searchParams.has("cursor");
  await page.route(proximaPagina, async (route) => {
    maisHits += 1;
    if (maisHits === 1) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Página de novo" }) });
    return route.continue();
  });
  await page.getByRole("button", { name: "Carregar mais" }).click();
  await expect(page.getByRole("alert")).toContainText("Página de novo");
  await expect(linhas(page)).toHaveCount(50);
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(linhas(page)).toHaveCount(51);
  await page.unroute(proximaPagina);

  // Resposta velha não vence: a primeira carga (moeda prata, com 50 linhas) atrasa; trocando para Buffunfa, a tela
  // mostra só o resultado novo, e a resposta atrasada nunca aparece.
  const membros = (await (await page.request.get(`/api/admin/members?search=muitosEs${run}`)).json()) as { members: { id: string }[] };
  const idMuitos = membros.members[0]!.id;
  const prataAtrasada = (url: URL) => url.pathname === "/api/admin/ledger" && url.searchParams.get("currency") === "silver";
  await page.route(prataAtrasada, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => undefined);
  });
  await page.goto(`/staff/extrato?currency=silver&userId=${idMuitos}`);
  await abrirFiltros(page);
  await page.getByRole("button", { name: "Buffunfa", exact: true }).click();
  await expect(page.getByText("Nenhum lançamento com esses filtros.")).toBeVisible();
  await page.waitForTimeout(2000);
  await expect(linhas(page)).toHaveCount(0);
  await expect(page.getByText("Nenhum lançamento com esses filtros.")).toBeVisible();
  await page.unroute(prataAtrasada);

  // Central: evento pedido que não está na lista é dito com clareza, e não troca por outro em silêncio.
  await page.goto("/staff/eventos?evento=00000000-0000-4000-8000-000000000000");
  await expect(page.getByText("Este evento não está na lista.")).toBeVisible();
});

/** Dez lançamentos de uma pessoa, em tipos diferentes, para encher a lista na tela. */
const dezLancamentos = (run: string) =>
  Array.from({ length: 10 }, (_, i) => ({
    amount: String(100 + i),
    kind: (["adjustment", "split_payout", "withdrawal"] as const)[i % 3],
    memo: `lançamento ${run} ${i}`,
  }));

test("extrato no desktop: barra de filtros de até 130px e 8 linhas inteiras em 1440x900 com 10 lançamentos (TASK-099)", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "layout de desktop");
  const run = `${tag()}l${Date.now().toString(36)}`;
  await login(page, "975", `layout${run}`, { ledger: dezLancamentos(run) });
  await login(page, "976", `staffLayout${run}`, { roles: ["staff"] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/staff/extrato");
  await esperarCarga(page);

  const barra = await page.getByRole("region", { name: "Filtros do extrato" }).boundingBox();
  expect(barra!.height).toBeLessThanOrEqual(130);
  await expect(linhas(page).filter({ hasText: `layout${run}` })).toHaveCount(10);
  const inteiras = await linhas(page).evaluateAll((trs) => trs.filter((tr) => tr.getBoundingClientRect().bottom <= window.innerHeight).length);
  expect(inteiras).toBeGreaterThanOrEqual(8);
  await shot(page, "guild-lista-1440x900-D", 1440);
});

test("extrato: a página não toma o foco no campo de pessoa, e Escape fecha o menu devolvendo o foco ao gatilho (TASK-099)", async ({ page }) => {
  const run = `${tag()}f${Date.now().toString(36)}`;
  await login(page, "977", `focoAlvo${run}`, { ledger: dezLancamentos(run) });
  await login(page, "978", `staffFoco${run}`, { roles: ["staff"] });
  await page.goto("/staff/extrato");
  await esperarCarga(page);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");

  if (isMobile(page)) {
    await abrirFiltros(page);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
    return;
  }
  const tipoBotao = page.getByRole("button", { name: /^Tipo/ });
  await tipoBotao.click();
  await expect(page.getByRole("checkbox", { name: "Estorno", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("checkbox", { name: "Estorno", exact: true })).toHaveCount(0);
  await expect(tipoBotao).toBeFocused();
});

test("extrato: celular sem rolagem lateral com 10 lançamentos e Tipo em chips (TASK-099)", async ({ page }) => {
  test.skip(!isMobile(page), "celular");
  const run = `${tag()}m${Date.now().toString(36)}`;
  await login(page, "979", `mobileLayout${run}`, { ledger: dezLancamentos(run) });
  await login(page, "980", `staffMobile${run}`, { roles: ["staff"] });
  await page.goto("/staff/extrato");
  await esperarCarga(page);
  await abrirFiltros(page);
  await expect(page.getByRole("group", { name: "Tipo de lançamento" }).getByRole("button", { name: "Estorno", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("extrato: CSV com erro do servidor mostra a mensagem e não baixa nada (TASK-099)", async ({ page }) => {
  const run = `${tag()}c${Date.now().toString(36)}`;
  await login(page, "967", `csvErro${run}`, { ledger: dezLancamentos(run) });
  await login(page, "968", `staffCsv${run}`, { roles: ["staff"] });
  const csv = (url: URL) => url.pathname === "/api/admin/ledger.csv";
  await page.route(csv, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha do CSV de propósito" }) }));
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.goto("/staff/extrato");
  await esperarCarga(page);
  await page.getByRole("button", { name: "Exportar CSV" }).click();
  await expect(page.getByText("Falha do CSV de propósito")).toBeVisible();
  await page.waitForTimeout(500);
  expect(downloads).toBe(0);
  await page.unroute(csv);
});

test("extrato: nome da pessoa vindo da URL aparece no filtro, e o detalhe abre pelo teclado com retorno do foco (TASK-099)", async ({ page }) => {
  const run = `${tag()}u${Date.now().toString(36)}`;
  const nome = `urlNome${run}`;
  await login(page, "981", nome, { ledger: dezLancamentos(run) });
  await login(page, "982", `staffUrl${run}`, { roles: ["staff"] });
  const membros = (await (await page.request.get(`/api/admin/members?search=${nome}`)).json()) as { members: { id: string }[] };
  await page.goto(`/staff/extrato?userId=${membros.members[0]!.id}`);
  await esperarCarga(page);
  await expect(linhas(page).first()).toContainText(nome);
  if (isMobile(page)) {
    await abrirFiltros(page);
    // O nome aparece também no gatilho do desktop (oculto aqui): conta só o que está visível.
    await expect(page.locator("section[aria-label='Filtros do extrato']").getByText(nome).locator("visible=true")).toBeVisible();
  } else {
    await expect(page.getByRole("button", { name: `Pessoa: ${nome}`, exact: true })).toBeVisible();
  }

  // Teclado: foco no "ver detalhes" da primeira linha, Enter abre o diálogo, Escape devolve o foco ao mesmo botão.
  const detalhes = page.getByRole("button", { name: "ver detalhes" }).first();
  await detalhes.focus();
  await page.keyboard.press("Enter");
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("heading", { name: "Lançamento" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeHidden();
  await expect(detalhes).toBeFocused();
});

test("extrato: colunas na ordem pedida, subtítulo novo e nenhum · solto nas linhas (TASK-099)", async ({ page }) => {
  const run = `${tag()}o${Date.now().toString(36)}`;
  await login(page, "983", `ordem${run}`, { ledger: dezLancamentos(run) });
  await login(page, "984", `staffOrdem${run}`, { roles: ["staff"] });
  await page.goto("/staff/extrato");
  await esperarCarga(page);
  await expect(page.getByText("Quem recebeu e quem pagou em prata e Buffunfa, com os estornos. Só leitura.")).toBeVisible();
  if (!isMobile(page)) {
    const colunas = await page.getByRole("columnheader").allTextContents();
    expect(colunas.map((c) => c.trim())).toEqual(["Data", "Pessoa", "Valor", "Lançamento", "Evento", "Moeda", "Origem", "Autor"]);
  }
  // Nenhum "·" solto no começo ou no fim de um item de linha: os itens quebram sem separador sobrando.
  const sobrando = await page.locator("tbody [data-meta] > span").evaluateAll((itens) =>
    itens
      .filter((i) => (i as HTMLElement).offsetParent !== null)
      .map((i) => i.textContent!.trim())
      .filter((t) => /^·|·$/.test(t)),
  );
  expect(sobrando).toEqual([]);
});
