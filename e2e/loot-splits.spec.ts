import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { login, ORIGIN } from "./session";

/**
 * Página de levas (TASK-103): o que falta dividir e o histórico das levas confirmadas, com filtros no endereço.
 * Caller vê só os próprios eventos, staff vê todos, membro é recusado. Os números batem com a aba Acerto do mesmo
 * evento. Paginação e erro com nova tentativa usam resposta simulada na rede, porque a página pega 50 levas por vez.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** Campos que o seed lê das respostas da API (evento, rascunho ou leva confirmada). */
interface Dto {
  id: string;
  name: string;
  code: string;
  roles: { id: string; name: string }[];
  lines: { id: string; discordUserId: string; payment: { withdrawalId: string } | null }[];
}

const post = async (page: Page, url: string, data: object = {}): Promise<Dto> => {
  const res = await page.request.post(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as Dto;
};

const put = async (page: Page, url: string, data: object) => {
  const res = await page.request.put(url, { headers: { Origin: ORIGIN }, data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
};

const get = async <T,>(page: Page, url: string): Promise<T> => {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return res.json() as Promise<T>;
};

/** A lista assenta: sem esqueleto na tela. */
const esperarCarga = (page: Page) => expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

const bloco = (page: Page, nome: "Falta dividir" | "Levas confirmadas") => page.getByRole("region", { name: nome, exact: true });

/** Linhas de um bloco que mencionam o evento. */
const linhasDe = (area: Locator, nomeEvento: string) => area.locator("tbody tr").filter({ hasText: nomeEvento });

/** Celular: abre o painel "Filtros". Desktop: abre o menu do filtro pelo nome. */
async function abrirFiltro(page: Page, nome: string) {
  if (isMobile(page)) {
    const toggle = page.getByRole("button", { name: /^Filtros/ });
    await expect(async () => {
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
    }).toPass();
    return;
  }
  const trigger = page.getByRole("button", { name: new RegExp(`^${nome}`) }).first();
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }).toPass();
}

async function escolherSituacao(page: Page, rotulo: string) {
  await abrirFiltro(page, "Situação");
  if (isMobile(page)) await page.getByRole("button", { name: rotulo, exact: true }).click();
  // Escolher fecha o menu (escolha única): o rádio some, então é clique, não `check()`, que espera o estado marcado.
  else await page.getByRole("radio", { name: rotulo, exact: true }).click();
  await esperarCarga(page);
}

async function escolherEvento(page: Page, nome: string) {
  await abrirFiltro(page, "Evento");
  await page.getByRole("textbox", { name: "Buscar evento" }).fill(nome);
  await page.locator("ul button").filter({ hasText: nome }).first().click();
  await esperarCarga(page);
}

/** Valor de um total da aba Acerto ("Pago no jogo" ou "Na carteira"): o primeiro número do rótulo, sem o texto de pessoas. */
const valorDoAcerto = (section: Locator, rotulo: string) => section.locator("dl > div").filter({ hasText: rotulo }).locator("dd > span.num").first().innerText();

/** Abre o Acerto de um evento pela Central (mesmo caminho das specs de split). */
async function abrirAcerto(page: Page, nomeEvento: string): Promise<Locator> {
  await page.goto("/staff/eventos");
  const lista = page.getByRole("region", { name: "Eventos", exact: true });
  await lista.getByRole("button", { name: new RegExp(nomeEvento) }).click();
  const painel = page.getByRole("region", { name: nomeEvento });
  await painel.getByRole("tab", { name: "Acerto" }).click();
  return painel.getByRole("region", { name: "Loot split" });
}

type Evento = { id: string; name: string; code: string };
type Semeados = { staff: string; caller: string; outroCaller: string; ana: string; bia: string; anaDiscord: string; sem: Evento; rascunho: Evento; paga: Evento; estornada: Evento; desfeita: Evento; doStaff: Evento; outro: Evento };

/**
 * Semeia uma rodada: eventos finalizados do caller (sem split, rascunho, paga, estornada, pago desfeito) e um do staff.
 * A ordem de criação importa: a fila mostra do mais antigo para o mais novo, e as levas do mais novo para o mais antigo.
 */
async function semear(browser: Browser, run: string): Promise<Semeados> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const nomes = { staff: `staffLs${run}`, caller: `callerLs${run}`, outro: `outroLs${run}`, ana: `anaLs${run}`, bia: `biaLs${run}` };
  const como = {
    staff: () => login(page, "791", nomes.staff, { roles: ["staff"] }),
    caller: () => login(page, "792", nomes.caller, { roles: ["caller"] }),
    outro: () => login(page, "796", nomes.outro, { roles: ["caller"] }),
    ana: () => login(page, "793", nomes.ana),
    bia: () => login(page, "794", nomes.bia),
  };

  await como.staff();
  const { roles } = await get<{ roles: { id: string; name: string }[] }>(page, "/api/event-roles");
  const modelo = await post(page, "/api/event-templates", {
    name: `Modelo levas ${run}`,
    description: null,
    minPartySize: 1,
    maxPartySize: 3,
    active: true,
    roles: [{ roleId: roles.find((r) => r.name === "Tank")!.id, slots: 3, buffunfaMin: 0, buffunfaMax: 0 }],
  });

  /** Até finalizado com presença medida: abre, inscreve ana, bia e o dono, inicia, finaliza, mede presença e põe taxa de 10%. */
  async function finalizado(dono: "caller" | "staff" | "outro", nome: string): Promise<{ evento: Evento; discord: Record<string, string> }> {
    await como[dono]();
    const evento = await post(page, "/api/events", { templateId: modelo.id, name: nome });
    await post(page, `/api/events/${evento.id}/transitions/open`);
    const discord: Record<string, string> = {};
    for (const quem of ["ana", "bia", dono] as const) {
      discord[quem] = await como[quem]();
      await post(page, `/api/events/${evento.id}/signups`, { slotId: evento.roles[0].id });
    }
    await como[dono]();
    await post(page, `/api/events/${evento.id}/transitions/start`);
    await post(page, `/api/events/${evento.id}/transitions/finish`);
    await put(page, `/api/events/${evento.id}/presence`, { entries: Object.values(discord).map((discordUserId) => ({ discordUserId, presenceBp: 10_000 })) });
    await put(page, `/api/events/${evento.id}/fee`, { fee: { type: "percent", value: "1000" } });
    return { evento: { id: evento.id, name: evento.name, code: evento.code }, discord };
  }

  // 1. Sem split: finalizado e sem nada, a primeira da fila.
  const sem = await finalizado("caller", `Sem split ${run}`);
  // 2. Rascunho: finalizado, com rascunho não confirmado. Vem depois, então aparece abaixo na fila.
  const rascunho = await finalizado("caller", `Rascunho ${run}`);
  await como.caller();
  await post(page, `/api/events/${rascunho.evento.id}/splits`, { totalSilver: "3000000" });

  // 3. Paga: confirmada com a Ana paga no jogo; a Bia e o dono ficam na carteira.
  const paga = await finalizado("caller", `Paga ${run}`);
  await como.caller();
  const rascunhoPaga = await post(page, `/api/events/${paga.evento.id}/splits`, { totalSilver: "10000000" });
  await post(page, `/api/events/${paga.evento.id}/splits/${rascunhoPaga.id}/confirm`, { paidInGameLineIds: [rascunhoPaga.lines.find((l: { discordUserId: string }) => l.discordUserId === paga.discord.ana)!.id] });

  // 4. Estornada: confirmada e depois estornada inteira pela staff.
  const estornada = await finalizado("caller", `Estornada ${run}`);
  await como.caller();
  const rascunhoEst = await post(page, `/api/events/${estornada.evento.id}/splits`, { totalSilver: "4000000" });
  await post(page, `/api/events/${estornada.evento.id}/splits/${rascunhoEst.id}/confirm`, { paidInGameLineIds: [] });
  await como.staff();
  await post(page, `/api/events/${estornada.evento.id}/splits/${rascunhoEst.id}/reversals`, { reason: "loot contado errado" });

  // 5. Pago desfeito: confirmada com a Ana paga no jogo, e a staff desfaz esse pago. Continua confirmada, com o desfazer marcado.
  const desfeita = await finalizado("caller", `Desfeita ${run}`);
  await como.caller();
  const rascunhoDes = await post(page, `/api/events/${desfeita.evento.id}/splits`, { totalSilver: "5000000" });
  const confirmadaDes = await post(page, `/api/events/${desfeita.evento.id}/splits/${rascunhoDes.id}/confirm`, {
    paidInGameLineIds: [rascunhoDes.lines.find((l: { discordUserId: string }) => l.discordUserId === desfeita.discord.ana)!.id],
  });
  const pagamento = confirmadaDes.lines.find((l) => l.discordUserId === desfeita.discord.ana)!.payment!;
  await como.staff();
  await post(page, `/api/events/${desfeita.evento.id}/splits/${rascunhoDes.id}/paid-in-game/reversals`, { withdrawalIds: [pagamento.withdrawalId], reason: "não recebeu no banco" });

  // 6. Do staff: confirmada pela staff, dona do próprio evento. O caller não deve ver.
  const doStaff = await finalizado("staff", `Do staff ${run}`);
  await como.staff();
  const rascunhoStaff = await post(page, `/api/events/${doStaff.evento.id}/splits`, { totalSilver: "2000000" });
  await post(page, `/api/events/${doStaff.evento.id}/splits/${rascunhoStaff.id}/confirm`, { paidInGameLineIds: [] });

  // 7. De outro caller: confirmada por outro caller. Nenhum dos testes do caller principal pode vê-la.
  const outro = await finalizado("outro", `Do outro caller ${run}`);
  await como.outro();
  const rascunhoOutro = await post(page, `/api/events/${outro.evento.id}/splits`, { totalSilver: "1500000" });
  await post(page, `/api/events/${outro.evento.id}/splits/${rascunhoOutro.id}/confirm`, { paidInGameLineIds: [] });

  await context.close();
  return {
    staff: nomes.staff,
    caller: nomes.caller,
    outroCaller: nomes.outro,
    outro: outro.evento,
    ana: nomes.ana,
    bia: nomes.bia,
    anaDiscord: paga.discord.ana,
    sem: sem.evento,
    rascunho: rascunho.evento,
    paga: paga.evento,
    estornada: estornada.evento,
    desfeita: desfeita.evento,
    doStaff: doStaff.evento,
  };
}

test.describe("página de levas (TASK-103)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });

  let s: Semeados;
  test.beforeAll(async ({ browser }) => {
    s = await semear(browser, `${tag()}${Date.now().toString(36)}`);
  });

  test("caller vê só os próprios eventos: fila do mais antigo para o mais novo, levas do mais novo para o mais antigo", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);

    // Fila: sem split, rascunho e a estornada (sem leva viva confirmada, então falta dividir de novo). A paga e a desfeita não entram.
    const fila = bloco(page, "Falta dividir");
    await expect(fila.locator("tbody tr")).toHaveCount(3);
    const nomesFila = await fila.locator("tbody tr").allInnerTexts();
    expect(nomesFila[0]).toContain(s.sem.name);
    expect(nomesFila[0]).toContain("Sem split");
    expect(nomesFila[0]).toContain("Dividir");
    expect(nomesFila[1]).toContain(s.rascunho.name);
    expect(nomesFila[1]).toContain("Rascunho não confirmado");
    expect(nomesFila[1]).toContain("Continuar rascunho");
    expect(nomesFila[2]).toContain(s.estornada.name);
    expect(nomesFila[2]).toContain("Sem split");

    const pagos = bloco(page, "Levas confirmadas");
    await expect(pagos.locator("tbody tr")).toHaveCount(3);
    const nomesPagos = await pagos.locator("tbody tr").allInnerTexts();
    expect(nomesPagos[0]).toContain(s.desfeita.name);
    expect(nomesPagos[1]).toContain(s.estornada.name);
    expect(nomesPagos[2]).toContain(s.paga.name);
    await expect(pagos).toContainText("Estornada");
    await expect(pagos).toContainText("1 pago no jogo desfeito");
    await expect(pagos).toContainText("Confirmada");

    // Evento de outra pessoa não aparece em nenhum bloco, e não há busca de pessoa para o caller.
    await expect(page.getByText(s.doStaff.name)).toHaveCount(0);
    await expect(page.getByText(s.outro.name)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Pessoa/ })).toHaveCount(0);

    // O celular não rola para o lado.
    if (isMobile(page)) {
      const cabe = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(cabe).toBe(true);
    }
  });

  test("caller abre Dividir e Abrir no evento e cai no evento certo", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);

    // Dividir da fila: o link leva ao Acerto do evento daquela linha, não de outro.
    await page.getByRole("link", { name: `Dividir no evento ${s.sem.name}` }).click();
    await expect(page).toHaveURL(new RegExp(`evento=${s.sem.id}`));
    await expect(page.getByRole("tab", { name: "Acerto" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(s.sem.name).first()).toBeVisible();

    // Abrir no evento, a partir do diálogo de uma leva confirmada.
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await bloco(page, "Levas confirmadas").getByRole("button", { name: `Ver quem recebeu na leva 1 de ${s.paga.name}` }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("link", { name: "Abrir no evento" }).click();
    await expect(page).toHaveURL(new RegExp(`evento=${s.paga.id}`));
    await expect(page.getByRole("tab", { name: "Acerto" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(s.paga.name).first()).toBeVisible();
  });

  test("staff vê eventos de outro dono, e o botão de evento do caller leva ao Acerto", async ({ page }) => {
    await login(page, "791", s.staff, { roles: ["staff"] });
    await page.goto(`/staff/splits?eventId=${s.paga.id}`);
    await esperarCarga(page);
    await expect(linhasDe(bloco(page, "Levas confirmadas"), s.paga.name)).toHaveCount(1);
    await expect(bloco(page, "Falta dividir")).toContainText("Nenhuma pendência com esses filtros.");

    // Pelo menu de evento, com a busca de pessoa disponível para a staff.
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await escolherEvento(page, s.desfeita.name);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Levas confirmadas")).toContainText(s.desfeita.name);
  });

  test("membro é recusado e não vê o item do menu", async ({ page }) => {
    await login(page, "795", `membroLs${tag()}${Date.now().toString(36)}`);
    await page.goto("/staff/splits");
    await expect(page.getByText("Acesso negado")).toBeVisible();
    await expect(page.getByRole("link", { name: "Loot splits" })).toHaveCount(0);
  });

  test("abrir uma leva mostra pessoa por pessoa, com os mesmos números da aba Acerto, e o endereço guarda a leva", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await bloco(page, "Levas confirmadas").getByRole("button", { name: `Ver quem recebeu na leva 1 de ${s.paga.name}` }).click();

    const dialogo = page.getByRole("dialog");
    await expect(dialogo.getByRole("heading", { name: "Leva 1", exact: true })).toBeVisible();
    await expect(dialogo).toContainText(s.ana);
    await expect(dialogo.getByRole("button", { name: /Desfazer/ })).toHaveCount(0);
    await expect(dialogo.getByRole("link", { name: "Abrir no evento" })).toHaveAttribute("href", `/staff/eventos?evento=${s.paga.id}`);

    // O alvo fica na URL: recarregar mantém o diálogo aberto, e é o que o link compartilhado leva.
    await expect(page).toHaveURL(/leva=/);
    await page.reload();
    await esperarCarga(page);
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Leva 1", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Mesmos números do Acerto do evento.
    const acerto = await abrirAcerto(page, s.paga.name);
    const emJogo = await valorDoAcerto(acerto, "Pago no jogo");
    const naCarteira = await valorDoAcerto(acerto, "Na carteira");
    await page.goto("/staff/splits");
    await esperarCarga(page);
    const linha = linhasDe(bloco(page, "Levas confirmadas"), s.paga.name);
    await expect(linha).toContainText(emJogo);
    await expect(linha).toContainText(naCarteira);

    // Link "Ver levas deste evento" no Acerto leva à página já filtrada.
    await abrirAcerto(page, s.paga.name);
    await page.getByRole("link", { name: "Ver levas deste evento" }).click();
    await esperarCarga(page);
    await expect(page).toHaveURL(new RegExp(`eventId=${s.paga.id}`));
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
  });

  test("leva estornada e pago desfeito aparecem identificados; dividir e continuar rascunho levam ao Acerto", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);

    await bloco(page, "Levas confirmadas").getByRole("button", { name: `Ver quem recebeu na leva 1 de ${s.estornada.name}` }).click();
    await expect(page.getByRole("dialog")).toContainText("Leva estornada");
    await page.keyboard.press("Escape");

    await page.getByRole("link", { name: "Continuar rascunho" }).click();
    await expect(page).toHaveURL(new RegExp(`evento=${s.rascunho.id}`));
    await expect(page.getByRole("tab", { name: "Acerto" })).toHaveAttribute("aria-selected", "true");
  });

  test("leva: foco vai ao título ao abrir, volta ao botão ao fechar, e o voltar não reabre a leva fechada", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);
    const botao = bloco(page, "Levas confirmadas").getByRole("button", { name: `Ver quem recebeu na leva 1 de ${s.paga.name}` });
    const dialogo = page.getByRole("dialog");

    await botao.click();
    await expect(dialogo).toBeVisible();
    await expect(page.getByRole("heading", { name: "Leva 1", exact: true })).toBeFocused();

    // Fechar troca a entrada do histórico: o voltar leva à lista, e não reabre a leva.
    // Dois "Fechar" no diálogo (o X e o do rodapé): o do rodapé é o último.
    await dialogo.getByRole("button", { name: "Fechar", exact: true }).last().click();
    await expect(dialogo).toHaveCount(0);
    await expect(botao).toBeFocused();
    await page.goBack();
    await expect(page).not.toHaveURL(/leva=/);
    await expect(dialogo).toHaveCount(0);

    // Voltar com a leva aberta fecha a leva.
    await botao.click();
    await expect(dialogo).toBeVisible();
    await page.goBack();
    await expect(page).not.toHaveURL(/leva=/);
    await expect(dialogo).toHaveCount(0);
  });

  test("filtros no endereço: situação, evento e período (caller)", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });

    await page.goto("/staff/splits?situation=pending");
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas")).toHaveCount(0);
    await expect(bloco(page, "Falta dividir").locator("tbody tr")).toHaveCount(3);

    await page.goto("/staff/splits?situation=reversed");
    await esperarCarga(page);
    await expect(bloco(page, "Falta dividir")).toHaveCount(0);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Levas confirmadas")).toContainText(s.estornada.name);

    await page.goto("/staff/splits?situation=paid_undone");
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Levas confirmadas")).toContainText(s.desfeita.name);

    await page.goto("/staff/splits?situation=confirmed");
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Levas confirmadas")).toContainText(s.paga.name);

    await page.goto(`/staff/splits?eventId=${s.paga.id}`);
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Falta dividir")).toContainText("Nenhuma pendência com esses filtros.");

    await page.goto("/staff/splits?from=2000-01-01&to=2000-01-02");
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas")).toContainText("Nenhuma leva com esses filtros.");
    await expect(bloco(page, "Falta dividir")).toContainText("Nenhuma pendência com esses filtros.");

    // Pela tela: a situação escolhida vai para o endereço e troca a lista.
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await escolherSituacao(page, "Estornada");
    await expect(page).toHaveURL(/situation=reversed/);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
  });

  test("caller não acha evento de outra pessoa na busca", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await abrirFiltro(page, "Evento");
    await page.getByRole("textbox", { name: "Buscar evento" }).fill(s.doStaff.name);
    await expect(page.getByText("Nenhum evento com esse nome ou código.")).toBeVisible();
    await page.getByRole("textbox", { name: "Buscar evento" }).fill(s.paga.name);
    await expect(page.locator("ul button").filter({ hasText: s.paga.name })).toHaveCount(1);
  });

  test("paginação acumula sem repetir e sem perder o lugar", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    const todas = (await get<{ splits: { id: string }[] }>(page, "/api/loot-splits?limit=200")).splits;
    expect(todas.length).toBe(3);
    const [primeira, segunda, terceira] = todas;

    await page.route(/\/api\/loot-splits\?/, async (route) => {
      const url = new URL(route.request().url());
      const body = url.searchParams.get("cursor") === "CURSOR-1" ? { splits: [terceira], nextCursor: null } : { splits: [primeira, segunda], nextCursor: "CURSOR-1" };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto("/staff/splits");
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(2);
    await expect(bloco(page, "Levas confirmadas")).toContainText("2 levas carregadas");

    await bloco(page, "Levas confirmadas").getByRole("button", { name: "Carregar mais" }).click();
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(3);
    await expect(bloco(page, "Levas confirmadas")).toContainText("3 levas no total");
    await expect(bloco(page, "Levas confirmadas").getByRole("button", { name: "Carregar mais" })).toHaveCount(0);
    await page.unroute(/\/api\/loot-splits\?/);
  });

  test("trocar de filtro no meio de uma busca não mostra o resultado antigo", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    let liberar!: () => void;
    const segurada = new Promise<void>((resolve) => (liberar = resolve));
    // Só a primeira carga (sem situação) fica presa; a troca de filtro passa direto.
    await page.route(/\/api\/loot-splits\?/, async (route) => {
      if (!new URL(route.request().url()).searchParams.has("situation")) await segurada;
      await route.continue().catch(() => undefined);
    });
    await page.goto("/staff/splits");
    await escolherSituacao(page, "Estornada");
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    liberar();
    await page.waitForTimeout(300);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(1);
    await expect(bloco(page, "Levas confirmadas")).toContainText(s.estornada.name);
    await expect(bloco(page, "Levas confirmadas")).not.toContainText(s.desfeita.name);
    await page.unroute(/\/api\/loot-splits\?/);
  });

  test("erro na carga mostra a mensagem e tentar de novo recarrega", async ({ page }) => {
    await login(page, "792", s.caller, { roles: ["caller"] });
    let falhou = false;
    await page.route(/\/api\/loot-splits\?/, async (route) => {
      if (!falhou) {
        falhou = true;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha ao buscar as levas." }) });
        return;
      }
      await route.continue();
    });
    await page.goto("/staff/splits");
    const erro = bloco(page, "Levas confirmadas").getByRole("alert");
    await expect(erro).toContainText("Falha ao buscar as levas.");
    await bloco(page, "Levas confirmadas").getByRole("button", { name: "Tentar de novo" }).click();
    await esperarCarga(page);
    await expect(bloco(page, "Levas confirmadas").locator("tbody tr")).toHaveCount(3);
    await page.unroute(/\/api\/loot-splits\?/);
  });
});
