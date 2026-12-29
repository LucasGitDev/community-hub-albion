import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { login, ORIGIN, snap } from "./session";
import { rowAction } from "./row-actions";

/**
 * Cargos no banimento (TASK-113): o resultado de banir, tentar de novo, atualizar e desbanir com lista.
 *
 * O bot está desligado no e2e, então a remoção de cargos real só produz `bot_off`. Os outros desfechos
 * (cargo que não saiu, passada em andamento, lista com 15 cargos) são **interceptados** com `page.route`, no
 * formato real do contrato: o banimento continua sendo gravado de verdade no banco, só a resposta da remoção
 * e a lista de cargos guardados são trocadas. Quem prova a regra de remoção é o teste do serviço.
 */

type Estado = "removed" | "not_removed";
interface Cargo {
  roleId: string;
  name: string;
  status: Estado;
  reason: string | null;
}
interface Desfecho {
  outcome: "completed" | "in_progress" | "bot_off" | "not_in_guild" | "discord_unavailable";
  message: string;
  roles: Cargo[];
}

// A lista se atualiza sozinha: uma busca interceptada ainda no ar quando o teste acaba derrubava o worker inteiro.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const RUN = String(Date.now()).slice(-7);
const u = (name: string) => `${name}-${RUN}${test.info().project.name === "mobile" ? "m" : "d"}`;
const como = (page: Page, index: string, username: string, roles: ("member" | "caller" | "staff" | "admin")[] = []) => login(page, index, username, { roles });

const tirado = (name: string): Cargo => ({ roleId: `r-${name}`, name, status: "removed", reason: null });
const recusado = (name: string, reason = "O Discord recusou: o bot não tem permissão para tirar este cargo."): Cargo => ({ roleId: `r-${name}`, name, status: "not_removed", reason });
const pendente = (name: string): Cargo => recusado(name, "Ainda não tentado");

/** Quadro do que a "API" devolve para o banido do teste: a lista guardada e a resposta de banir ou tentar de novo. */
interface Cenario {
  username: string;
  roles: Cargo[];
  /** Resposta de banir. Ausente = o banimento real (bot desligado). */
  ban?: Desfecho;
  /** Resposta de tentar de novo: um desfecho, ou um erro da API (403 de staff sobre staff ou admin). */
  retry?: Desfecho | { status: number; message: string };
}

/** Intercepta só o necessário: o banimento e a tentativa são reais no banco, a resposta da remoção é trocada. */
async function interceptar(page: Page, cenario: Cenario): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/admin/members",
    async (route: Route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const m of body.members) if (m.discordUsername === cenario.username && m.ban) m.ban.roles = cenario.roles;
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => /\/api\/admin\/members\/[^/]+\/ban$/.test(url.pathname),
    async (route: Route) => {
      const req = route.request();
      if (req.method() === "DELETE") {
        const res = await route.fetch();
        const removedRoles = cenario.roles.filter((r) => r.status === "removed").map(({ roleId, name }) => ({ roleId, name, status: "removed", reason: null }));
        await route.fulfill({ response: res, json: { removedRoles } });
        return;
      }
      if (req.method() !== "POST") return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      if (cenario.ban) {
        cenario.roles = cenario.ban.roles;
        body.roleRemoval = { outcome: cenario.ban.outcome, message: cenario.ban.message, roles: cenario.ban.roles };
      }
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => /\/api\/admin\/members\/[^/]+\/ban\/roles\/retry$/.test(url.pathname),
    async (route: Route) => {
      const retry = cenario.retry;
      if (retry && "status" in retry) {
        await route.fulfill({ status: retry.status, contentType: "application/json", body: JSON.stringify({ message: retry.message }) });
        return;
      }
      const res = await route.fetch();
      const body = await res.json();
      if (retry) {
        // Resposta vazia (bot desligado) não muda o que está gravado: a lista continua a mesma.
        if (retry.roles.length > 0) cenario.roles = retry.roles;
        body.roleRemoval = { outcome: retry.outcome, message: retry.message, roles: retry.roles };
      }
      await route.fulfill({ response: res, json: body });
    },
  );
}

/** Admin abre a lista, busca o alvo e abre o item "Banir" ou "Desbanir" da linha. */
async function abrirMenu(page: Page, username: string, item: "Banir" | "Desbanir"): Promise<{ dialog: Locator; row: Locator }> {
  await page.goto("/admin/membros");
  await page.getByLabel("Buscar por nick ou usuário do Discord").fill(username);
  const row = page.getByRole("row").filter({ hasText: `@${username}` });
  await expect(row).toBeVisible();
  await rowAction(page, row, item);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return { dialog, row };
}

async function banir(page: Page, dialog: Locator, motivo = "roubou o loot do split de 12/09"): Promise<void> {
  await dialog.getByLabel("Motivo do banimento").fill(motivo);
  await dialog.getByRole("button", { name: /^Banir / }).click();
}

/**
 * Ban com cargos de um cenário: o alvo entra, o admin (`base` + 0) bane pela lista e o diálogo fica aberto com o
 * resultado. `base` é um índice por teste: testes rodam em paralelo e cada login precisa de Discord ID próprio.
 */
async function prepararBanimento(page: Page, base: string, cenario: Cenario): Promise<{ dialog: Locator; row: Locator }> {
  await como(page, `${base}1`, cenario.username);
  await como(page, `${base}0`, u(`chefe-${base}`), ["admin"]);
  await interceptar(page, cenario);
  const alvo = await abrirMenu(page, cenario.username, "Banir");
  await banir(page, alvo.dialog);
  return alvo;
}

test("banir com cargo que não saiu mostra o motivo, o banimento vale e tentar de novo tira o resto (AC#3, AC#4)", async ({ page }) => {
  const username = u("cargo-parcial");
  const { dialog, row } = await prepararBanimento(page, "62", {
    username,
    roles: [],
    ban: {
      outcome: "completed",
      message: "Remoção de cargos concluída.",
      roles: [tirado("Diretoria"), recusado("Impulsionador", "Cargo de integração (ex.: impulsionador do servidor): só sai pela própria integração."), tirado("Membro")],
    },
    retry: {
      outcome: "completed",
      message: "Remoção de cargos concluída.",
      roles: [tirado("Diretoria"), tirado("Impulsionador"), tirado("Membro")],
    },
  });

  // O diálogo fica aberto com o resultado: o que saiu, o que não saiu e por quê, e o banimento já vale.
  await expect(dialog.getByRole("alert")).toContainText("alguns cargos não saíram");
  await expect(dialog.getByRole("alert")).toContainText("O banimento já vale");
  const lista = dialog.getByRole("list", { name: "Cargos do banido" });
  await expect(lista.getByText("Impulsionador", { exact: true })).toBeVisible();
  await expect(lista.getByText("Cargo de integração", { exact: false })).toBeVisible();
  // Estado sem depender só da cor: ícone com texto acessível. O motivo aparece sem prefixo repetido.
  await expect(lista.getByText("Tirado", { exact: true })).toHaveCount(2);
  // Item 10: o anúncio de alerta traz só título e resumo, nunca a lista. Lista sem rolagem não recebe foco.
  await expect(dialog.getByRole("alert")).not.toContainText("Impulsionador");
  await expect(lista).not.toHaveAttribute("tabindex", "0");
  // O foco vai para o resultado, e o anúncio é de alerta (algo não saiu).
  await expect(dialog.locator(":focus")).toHaveAttribute("role", "alert");
  await snap(page, "cargo-parcial-resultado");

  // Tentar de novo: a resposta traz tudo tirado, e o resultado passa a dizer isso.
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("status")).toContainText("Todos os cargos saíram");
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
  // Fechar devolve o foco ao botão "Ações" da linha, de onde o admin partiu.
  await expect(row.getByRole("button", { name: /^Ações de / })).toBeFocused();
  await expect(row.getByText("Banido", { exact: true })).toBeVisible();
});

test("banir com passada em andamento mostra o que já saiu, diz que continua e Atualizar busca o estado (AC#3)", async ({ page }) => {
  const username = u("cargo-andamento");
  const cenario: Cenario = {
    username,
    roles: [],
    ban: {
      outcome: "in_progress",
      message: "A remoção continua em segundo plano. Os cargos que ainda faltam aparecem como não removidos até terminar.",
      roles: [tirado("Diretoria"), pendente("Guilda")],
    },
  };
  const { dialog } = await prepararBanimento(page, "65", cenario);

  await expect(dialog.getByRole("status")).toContainText("ainda estão sendo tirados");
  await expect(dialog.getByRole("status")).toContainText("1 cargo já saiu");
  await expect(dialog.getByRole("button", { name: "Atualizar" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);

  // Atualizar lê a lista de novo: a passada terminou, e o resultado vira "todos saíram".
  cenario.roles = [tirado("Diretoria"), tirado("Guilda")];
  await dialog.getByRole("button", { name: "Atualizar" }).click();
  await expect(dialog.getByRole("status")).toContainText("Todos os cargos saíram");
  await expect(dialog.getByRole("button", { name: "Atualizar" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("banido sem cargos guardados diz que ainda não foi verificado, e oferece tirar os cargos (AC#3)", async ({ page }) => {
  const username = u("cargo-antigo");
  await como(page, "66", username);
  await como(page, "67", u("chefe-67"), ["admin"]);
  // Banido sem registro de cargos: o mesmo estado de quem foi banido antes desta versão.
  await page.request.post(`/api/admin/members/${await idDo(page, username)}/ban`, { data: { reason: "banido antes da remoção de cargos" }, headers: { Origin: ORIGIN } });

  const { dialog } = await abrirMenu(page, username, "Desbanir");
  await expect(dialog.getByText("Ainda não foi verificado quais cargos a pessoa tinha no Discord.", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tirar cargos no Discord" })).toBeVisible();
  // Nunca afirma que a pessoa não tinha cargo: isso não se sabe sem olhar o Discord.
  await expect(dialog.getByText("não tinha", { exact: false })).toHaveCount(0);
  await expect(dialog.getByText("sem cargo", { exact: false })).toHaveCount(0);
  await expect(dialog.getByRole("list", { name: "Cargos do banido" })).toHaveCount(0);
  await snap(page, "cargo-banido-antigo");
});

/** UUID do usuário pela busca da lista (o e2e só conhece o Discord ID). */
/** Medida só depois da animação de entrada: no meio dela a caixa do diálogo ainda está em escala. */
async function semAnimacao(dialog: Locator): Promise<void> {
  await expect.poll(() => dialog.evaluate((node) => node.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
}

/** O elemento está inteiro dentro da área visível do diálogo (que rola por dentro) e da janela. */
async function dentroDaArea(page: Page, dialog: Locator, el: Locator): Promise<void> {
  await semAnimacao(dialog);
  const caixa = await dialog.boundingBox();
  const alvo = await el.boundingBox();
  const janela = page.viewportSize();
  expect(caixa && alvo && janela).toBeTruthy();
  if (!caixa || !alvo || !janela) return;
  expect(alvo.y).toBeGreaterThanOrEqual(caixa.y);
  // Com folga da borda de baixo do diálogo (o padding), e não encostado nela: encostado parece cortado.
  expect(alvo.y + alvo.height).toBeLessThanOrEqual(caixa.y + caixa.height - 8);
  expect(alvo.y + alvo.height).toBeLessThanOrEqual(janela.height);
}

async function idDo(page: Page, username: string): Promise<string> {
  const res = await page.request.get(`/api/admin/members?search=${encodeURIComponent(username)}&filter=todos`);
  const body = await res.json();
  return body.members.find((m: { discordUsername: string }) => m.discordUsername === username).id as string;
}

test("desbanir avisa que os cargos não voltam, e depois lista os que saíram para devolver (AC#2, AC#7)", async ({ page }) => {
  const username = u("cargo-desbanir");
  const cenario: Cenario = {
    username,
    roles: [tirado("Diretoria"), recusado("Impulsionador", "Cargo de integração"), tirado("Membro")],
  };
  await como(page, "68", username);
  await como(page, "69", u("chefe-69"), ["admin"]);
  await page.request.post(`/api/admin/members/${await idDo(page, username)}/ban`, { data: { reason: "saiu do evento sem avisar" }, headers: { Origin: ORIGIN } });
  await como(page, "69", u("chefe-69"), ["admin"]);
  await interceptar(page, cenario);

  const { dialog } = await abrirMenu(page, username, "Desbanir");
  // Antes de desbanir: o aviso de que os cargos não voltam sozinhos, e o que saiu e o que não saiu.
  await expect(dialog.getByText("não voltam sozinhos", { exact: false })).toBeVisible();
  const lista = dialog.getByRole("list", { name: "Cargos do banido" });
  await expect(lista.getByText("Diretoria", { exact: true })).toBeVisible();
  await expect(lista.getByText("Impulsionador", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();

  await dialog.getByRole("button", { name: /^Desbanir / }).click();
  await expect(dialog.getByRole("status")).toContainText("foi desbanido");
  // Depois: só o que saiu, para devolver no Discord. O que não saiu não entra na lista de devolver.
  const devolver = dialog.getByRole("list", { name: "Cargos que saíram no banimento" });
  await expect(devolver.getByText("Diretoria", { exact: true })).toBeVisible();
  await expect(devolver.getByText("Membro", { exact: true })).toBeVisible();
  await expect(devolver.getByText("Impulsionador", { exact: true })).toHaveCount(0);
  await snap(page, "cargo-desbanido-lista");
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("desbanir sem cargo guardado não mostra lista vazia e não afirma que não havia cargo (AC#7)", async ({ page }) => {
  const username = u("cargo-desbanir-antigo");
  await como(page, "70", username);
  await como(page, "71", u("chefe-71"), ["admin"]);
  await page.request.post(`/api/admin/members/${await idDo(page, username)}/ban`, { data: { reason: "banido antes da remoção" }, headers: { Origin: ORIGIN } });
  await como(page, "71", u("chefe-71"), ["admin"]);

  const { dialog } = await abrirMenu(page, username, "Desbanir");
  await dialog.getByRole("button", { name: /^Desbanir / }).click();
  await expect(dialog.getByRole("status")).toContainText("foi desbanido");
  await expect(dialog.getByText("Não há cargos guardados neste banimento", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("list", { name: "Cargos que saíram no banimento" })).toHaveCount(0);
  await expect(dialog.getByText("não tinha", { exact: false })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("lista com 15 cargos e um nome longo cabe no celular, com rolagem dentro do diálogo e sem rolagem lateral (AC#6)", async ({ page }) => {
  const username = u("cargo-muitos");
  const nomes = Array.from({ length: 14 }, (_, i) => `Guilda de Teste Número ${i + 1}`);
  const cargos: Cargo[] = [
    ...nomes.map((nome, i) => (i % 4 === 0 ? recusado(nome, "O Discord recusou: o bot não tem permissão para tirar este cargo.") : tirado(nome))),
    tirado("Diretoria da Confederação Internacional de Guildas Associadas do Servidor Principal Recruta"),
  ];
  const { dialog } = await prepararBanimento(page, "72", {
    username,
    roles: [],
    ban: { outcome: "completed", message: "Remoção de cargos concluída.", roles: cargos },
  });
  await expect(dialog.getByRole("alert")).toBeVisible();

  const lista = dialog.getByRole("list", { name: "Cargos do banido" });
  await expect(lista.getByRole("listitem")).toHaveCount(15);
  // Item 10: lista que rola recebe foco de teclado.
  await expect(lista).toHaveAttribute("tabindex", "0");
  // A rolagem é da lista, dentro do diálogo: a lista é mais alta do que a área que ocupa.
  expect(await lista.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  // Texto só para leitor de tela fica preso à lista: fora dela, esticava o diálogo e o título abria cortado.
  expect(await lista.evaluate((el) => Array.from(el.querySelectorAll(".sr-only")).every((n) => (n as HTMLElement).offsetParent?.closest("ul") === el))).toBe(true);
  // Item 6: a sombra embaixo diz que há mais itens (a lista que rola não é cortada em silêncio).
  expect(await lista.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
  // Nada escapa do diálogo nem gera rolagem lateral da página.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const caixa = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(caixa && viewport && caixa.x >= 0 && caixa.x + caixa.width <= viewport.width + 0.5).toBe(true);
  await snap(page, "cargos-muitos-lista");
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("a API recusa tentar de novo: a frase da API aparece no diálogo, e nada muda (AC#5)", async ({ page }) => {
  const username = u("cargo-recusa");
  const { dialog } = await prepararBanimento(page, "74", {
    username,
    roles: [],
    ban: { outcome: "completed", message: "Remoção de cargos concluída.", roles: [tirado("Diretoria"), recusado("Guilda")] },
    retry: { status: 403, message: "Só um admin mexe nos cargos de alguém da staff ou de outro admin." },
  });
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: "Só um admin mexe nos cargos" })).toBeVisible();
  // Item 9: o erro recebe o foco, para quem usa teclado ouvir o motivo.
  await expect(dialog.getByRole("alert").filter({ hasText: "Só um admin mexe nos cargos" })).toBeFocused();
  // O banimento segue valendo e o resultado continua na tela.
  await expect(dialog.getByRole("list", { name: "Cargos do banido" })).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

/** Banido de verdade, pela API, antes de abrir a tela: o estado que a lista mostra para quem já estava banido. */
async function banidoPelaApi(page: Page, username: string, base: string): Promise<void> {
  await como(page, `${base}1`, username);
  await como(page, `${base}0`, u(`chefe-${base}`), ["admin"]);
  const id = await idDo(page, username);
  const res = await page.request.post(`/api/admin/members/${id}/ban`, { data: { reason: "saiu do evento sem avisar" }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(200);
}

test("remoção interrompida na lista: sem afirmar que continua, Atualizar sem mudança oferece tentar de novo, e o foco abre em Voltar (AC#1, item 8)", async ({ page }) => {
  const username = u("cargo-interrompido");
  const cenario: Cenario = { username, roles: [tirado("Diretoria"), pendente("Guilda")] };
  await banidoPelaApi(page, username, "78");
  await interceptar(page, cenario);

  const { dialog } = await abrirMenu(page, username, "Desbanir");
  // Foco inicial no caminho seguro: "Voltar", nunca em "Tirar cargos" ou na lista.
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeFocused();
  // Aberto pela lista, sem resposta nova: não dá para dizer que a passada segue.
  await expect(dialog.getByRole("alert")).toContainText("há cargos sem resultado");
  await expect(dialog.getByText("continua", { exact: false })).toHaveCount(0);
  await expect(dialog.getByText("segundo plano", { exact: false })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Atualizar" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();

  // Atualizar sem nenhuma mudança: o texto admite que não sabe, e segue oferecendo tentar de novo.
  await dialog.getByRole("button", { name: "Atualizar" }).click();
  await expect(dialog.getByRole("alert")).toContainText("não mudou");
  await expect(dialog.getByText("segundo plano", { exact: false })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();

  // Tentar de novo usa a resposta: tudo sai, e o resultado diz isso.
  cenario.retry = { outcome: "completed", message: "Remoção de cargos concluída.", roles: [tirado("Diretoria"), tirado("Guilda")] };
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("status")).toContainText("Todos os cargos de");
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Voltar" }).click();
  await expect(dialog).toBeHidden();
});

test("nova tentativa usa os cargos da resposta: com bot desligado a lista fica, e se a releitura cai o resultado continua valendo (item 2)", async ({ page }) => {
  const username = u("cargo-resposta");
  const cenario: Cenario = { username, roles: [tirado("Diretoria"), recusado("Impulsionador", "Cargo de integração")] };
  await banidoPelaApi(page, username, "80");
  await interceptar(page, cenario);
  const { dialog } = await abrirMenu(page, username, "Desbanir");

  // Bot desligado: a resposta vem vazia. A lista que já existia continua na tela, e não aparece falha.
  cenario.retry = { outcome: "bot_off", message: "Bot desligado: os cargos não foram verificados no Discord.", roles: [] };
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("list", { name: "Cargos do banido" }).getByText("Impulsionador", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Não foi possível tentar de novo")).toHaveCount(0);

  // A releitura da lista cai depois de uma tentativa que funcionou: o resultado é o da resposta, sem aviso de falha.
  await page.route(
    (url) => url.pathname === "/api/admin/members",
    (route: Route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha ao ler a lista." }) }),
  );
  cenario.retry = { outcome: "completed", message: "Remoção de cargos concluída.", roles: [tirado("Diretoria"), tirado("Impulsionador")] };
  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(dialog.getByRole("status")).toContainText("Todos os cargos de");
  await expect(dialog.getByText("Não foi possível tentar de novo")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Voltar" }).click();
  await expect(dialog).toBeHidden();
});

test("Atualizar que não acha a pessoa diz que não deu para atualizar, e o aviso recebe o foco (item 3, 9)", async ({ page }) => {
  const username = u("cargo-sumiu");
  const cenario: Cenario = { username, roles: [pendente("Guilda")] };
  await banidoPelaApi(page, username, "82");
  await interceptar(page, cenario);
  const { dialog } = await abrirMenu(page, username, "Desbanir");

  // A lista de banidos deixa de trazer a pessoa no momento da atualização.
  await page.route(
    (url) => url.pathname === "/api/admin/members",
    async (route: Route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, members: [] } });
    },
  );
  await dialog.getByRole("button", { name: "Atualizar" }).click();
  const aviso = dialog.getByRole("alert").filter({ hasText: "Não deu para atualizar" });
  await expect(aviso).toBeVisible();
  await expect(aviso).toBeFocused();
});

test("fora do servidor: tom neutro, sem falar de bot, e tentar de novo continua disponível (item 6)", async ({ page }) => {
  const username = u("cargo-fora");
  await como(page, "84", username);
  await como(page, "85", u("chefe-85"), ["admin"]);
  await interceptar(page, {
    username,
    roles: [],
    ban: { outcome: "not_in_guild", message: "Fora do servidor: não há cargos para tirar no Discord. Tente de novo se a pessoa voltar.", roles: [] },
  });
  const { dialog } = await abrirMenu(page, username, "Banir");
  await banir(page, dialog, "saiu do servidor antes do split");
  const resultado = dialog.getByRole("status");
  await expect(resultado).toContainText("Fora do servidor, sem cargos para tirar");
  await expect(dialog.getByText("Bot desligado", { exact: false })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  await snap(page, "fora-do-servidor");
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("enquanto grava, Esc, clique fora e Fechar não fazem nada; o foco do formulário vai ao motivo (item 7, 8)", async ({ page }) => {
  const username = u("cargo-ocupado");
  await como(page, "86", username);
  await como(page, "87", u("chefe-87"), ["admin"]);
  // A resposta fica presa até o teste liberar: dá tempo de provar que o diálogo não fecha durante a espera.
  let liberar: () => void = () => undefined;
  const preso = new Promise<void>((resolve) => (liberar = resolve));
  await page.route(
    (url) => /\/api\/admin\/members\/[^/]+\/ban$/.test(url.pathname),
    async (route: Route) => {
      if (route.request().method() !== "POST") return route.continue();
      await preso;
      await route.continue();
    },
  );
  const { dialog } = await abrirMenu(page, username, "Banir");
  // Item 8: o motivo recebe o foco ao abrir o formulário.
  await expect(dialog.getByLabel("Motivo do banimento")).toBeFocused();
  await banir(page, dialog, "roubou o loot do split de 12/09");
  await expect(dialog.getByRole("button", { name: "Banindo…" })).toBeDisabled();

  await page.keyboard.press("Escape");
  await page.mouse.click(4, 4);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Banindo…" })).toBeDisabled();

  liberar();
  await expect(dialog.getByRole("alert")).toContainText("os cargos não foram tirados");
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});

test("erro ao banir aparece no formulário com o foco, e o formulário continua preenchido (item 9)", async ({ page }) => {
  const username = u("cargo-erro-banir");
  await como(page, "88", username);
  await como(page, "89", u("chefe-89"), ["admin"]);
  await page.route(
    (url) => /\/api\/admin\/members\/[^/]+\/ban$/.test(url.pathname),
    (route: Route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha ao gravar o banimento." }) }) : route.continue()),
  );
  const { dialog } = await abrirMenu(page, username, "Banir");
  await banir(page, dialog, "roubou o loot do split de 12/09");
  const erro = dialog.getByRole("alert").filter({ hasText: "Falha ao gravar o banimento." });
  await expect(erro).toBeFocused();
  // Item 3: ao surgir, o erro fica inteiro dentro da área visível do diálogo (no celular ele nasce abaixo da dobra).
  await dentroDaArea(page, dialog, erro);
  await expect(dialog.getByLabel("Motivo do banimento")).toHaveValue("roubou o loot do split de 12/09");
  await dialog.getByRole("button", { name: "Voltar" }).click();
  await expect(dialog).toBeHidden();
});

test("erro ao desbanir aparece na gestão do banido e recebe o foco (item 9)", async ({ page }) => {
  const username = u("cargo-erro-desbanir");
  await banidoPelaApi(page, username, "90");
  await page.route(
    (url) => /\/api\/admin\/members\/[^/]+\/ban$/.test(url.pathname),
    (route: Route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha ao desbanir agora." }) }) : route.continue()),
  );
  const { dialog } = await abrirMenu(page, username, "Desbanir");
  await dialog.getByRole("button", { name: /^Desbanir / }).click();
  const erro = dialog.getByRole("alert").filter({ hasText: "Falha ao desbanir agora." });
  await expect(erro).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeVisible();
});

test("formulário de banir: título na margem do texto, Banir acima de Voltar no celular (item 1, 2)", async ({ page }) => {
  const username = u("cargo-form");
  await como(page, "941", username);
  await como(page, "940", u("chefe-940"), ["admin"]);
  await interceptar(page, { username, roles: [] });
  const { dialog } = await abrirMenu(page, username, "Banir");

  // Item 1: este diálogo não tem X, então o título não guarda folga e alinha com o texto.
  await semAnimacao(dialog);
  const titulo = dialog.getByRole("heading", { name: `Banir ${username}?` });
  const descricao = dialog.getByText("A conta continua na lista", { exact: false });
  const tituloBox = await titulo.boundingBox();
  const descricaoBox = await descricao.boundingBox();
  expect(tituloBox && descricaoBox).toBeTruthy();
  if (tituloBox && descricaoBox) expect(Math.abs(tituloBox.x - descricaoBox.x)).toBeLessThanOrEqual(1);

  // Item 2: no celular, Banir fica acima de Voltar; no desktop, à direita, como no resto do painel.
  const banir = dialog.getByRole("button", { name: /^Banir / });
  const voltar = dialog.getByRole("button", { name: "Voltar" });
  const a = await banir.boundingBox();
  const b = await voltar.boundingBox();
  expect(a && b).toBeTruthy();
  if (a && b) expect(test.info().project.name === "mobile" ? a.y < b.y : a.x > b.x).toBe(true);
  const motivo = dialog.getByLabel("Motivo do banimento");
  await motivo.fill("roubou");
  await motivo.focus();
  // O texto do mural (TASK-114.02) entra entre o motivo e os botões: Tab passa por ele antes de Banir.
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Texto do mural (opcional)")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(banir).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(voltar).toBeFocused();
  await voltar.click();
  await expect(dialog).toBeHidden();
});

test("Atualizar depois de desbanida por outra pessoa diz isso, sem virar o formulário de banir (item 4)", async ({ page }) => {
  const username = u("cargo-outro");
  await banidoPelaApi(page, username, "92");
  await interceptar(page, { username, roles: [tirado("Diretoria"), pendente("Guilda")] });
  const { dialog } = await abrirMenu(page, username, "Desbanir");

  // Outra pessoa desbane enquanto o diálogo está aberto.
  const res = await page.request.delete(`/api/admin/members/${await idDo(page, username)}/ban`, { headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(200);
  await dialog.getByRole("button", { name: "Atualizar" }).click();

  await expect(dialog.getByText("Esta pessoa já foi desbanida.")).toBeVisible();
  await expect(dialog.getByLabel("Motivo do banimento")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /^Banir / })).toHaveCount(0);
  await expect(dialog.getByText("Não deu para atualizar")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();

  // A lista já não traz a pessoa como banida.
  const lista = await (await page.request.get(`/api/admin/members?search=${encodeURIComponent(username)}&filter=banidos`)).json();
  expect(lista.members.some((m: { discordUsername: string }) => m.discordUsername === username)).toBe(false);
});
