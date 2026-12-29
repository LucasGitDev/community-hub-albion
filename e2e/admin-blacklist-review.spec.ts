import { expect, test, type Locator, type Page } from "@playwright/test";
import { discordId, login, ORIGIN } from "./session";
import { actionsTrigger, rowAction } from "./row-actions";

/**
 * Revisão da blacklist (TASK-114.02, itens 1 a 10): o que a staff digita e não vê sair, conflito em edição que volta
 * como edição, falha ao abrir a entrada do conflito, gravar a entrada aberta sem perder o cadastro pendente, tirar
 * entrada já tirada, foco e largura dos diálogos, e o vazio de "Fora da lista".
 */

const RUN = String(Date.now()).slice(-7);
const u = (name: string, project: string) => `${name}-${RUN}${project === "mobile" ? "m" : "d"}`;

const rowOf = (page: Page, name: string): Locator => page.locator("li").filter({ has: page.getByRole("heading", { name }) });

/** Busca na tela: espera a resposta da API para o termo (o debounce vem antes). */
async function search(page: Page, term: string): Promise<void> {
  const resposta = page.waitForResponse((r) => r.url().includes("/api/admin/blacklist?") && new URL(r.url()).searchParams.get("q") === term.trim());
  await page.getByLabel("Buscar na blacklist").fill(term);
  await resposta;
}

async function seed(page: Page, body: object): Promise<string> {
  const res = await page.request.post("/api/admin/blacklist", { data: body, headers: { Origin: ORIGIN } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { entry: { id: string } }).entry.id;
}

async function openBlacklist(page: Page): Promise<void> {
  await page.goto("/admin/blacklist");
  await expect(page.getByRole("heading", { name: "Blacklist", exact: true })).toBeVisible();
}

/** Abre o cadastro novo pelo botão do cabeçalho e devolve o diálogo. */
async function openAdd(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Adicionar pessoa à blacklist" })).toBeVisible();
  return dialog;
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("identificador digitado e não incluído entra ao gravar o cadastro novo", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-novo-admin", u("rv-novo-chefe", project), { roles: ["admin"] });
  const nome = u("Sem Incluir", project);
  const discord = discordId("rv-novo-d");
  await openBlacklist(page);
  const dialog = await openAdd(page);
  await dialog.getByLabel("Nome", { exact: true }).fill(nome);
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  // Nenhum clique em Incluir: o valor digitado tem de entrar ao gravar.
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();

  await expect(dialog).toBeHidden();
  await search(page, discord);
  await expect(rowOf(page, nome).getByText(`ID do Discord: ${discord}`)).toBeVisible();
});

test("identificador inválido digitado não envia: o erro fica no campo, que recebe o foco", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-invalido-admin", u("rv-invalido-chefe", project), { roles: ["admin"] });
  await openBlacklist(page);
  const dialog = await openAdd(page);
  await dialog.getByLabel("Nome", { exact: true }).fill(u("Invalido", project));
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_handle");
  await dialog.getByLabel("Valor do identificador").fill("@");
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();

  const campo = dialog.getByLabel("Valor do identificador");
  await expect(campo).toHaveAttribute("aria-invalid", "true");
  await expect(campo).toHaveAccessibleDescription(/Informe o valor do identificador\./);
  await expect(campo).toBeFocused();
  await expect(dialog).toBeVisible();
});

test("editar com identificador digitado mostra o incluído na revisão e grava", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-edit-admin", u("rv-edit-chefe", project), { roles: ["admin"] });
  const nome = u("Edita Pendente", project);
  const discord = discordId("rv-edit-d");
  await seed(page, { displayName: nome, identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);

  await rowAction(page, rowOf(page, nome), "Editar");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  await dialog.getByRole("button", { name: "Revisar alterações" }).click();

  await expect(dialog.getByRole("heading", { name: "Confirmar alterações" })).toBeVisible();
  await expect(dialog.getByText(`Em ${nome}`)).toBeVisible();
  await expect(dialog.getByText(`ID do Discord: ${discord}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Confirmar e gravar" }).click();
  await expect(dialog).toBeHidden();
  await search(page, discord);
  await expect(rowOf(page, nome)).toBeVisible();
});

test("conflito em edição volta como edição: mesma entrada e o que foi marcado para sair continua marcado", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-conf-ed-admin", u("rv-conf-ed-chefe", project), { roles: ["admin"] });
  const dono = u("Dono Conflito", project);
  const discordDono = discordId("rv-conf-ed-dono");
  const alvo = u("Edita Conflito", project);
  const pid = `PIDC${RUN}${project === "mobile" ? "m" : "d"}`;
  await seed(page, { displayName: dono, identifiers: [{ kind: "discord_id", value: discordDono }] });
  await seed(page, { displayName: alvo, identifiers: [{ kind: "common_nick", value: alvo }, { kind: "player_id", value: pid }] });
  await openBlacklist(page);
  await search(page, alvo);

  await rowAction(page, rowOf(page, alvo), "Editar");
  const edicao = page.getByRole("dialog");
  await edicao.getByRole("button", { name: `Tirar ${pid}` }).click();
  await edicao.getByLabel("Tipo do identificador").selectOption("discord_id");
  await edicao.getByLabel("Valor do identificador").fill(discordDono);
  await edicao.getByRole("button", { name: "Incluir" }).click();
  await edicao.getByRole("button", { name: "Revisar alterações" }).click();
  await edicao.getByRole("button", { name: "Confirmar e gravar" }).click();
  await expect(edicao.getByRole("button", { name: `Abrir a entrada de ${dono}` })).toBeVisible();

  await edicao.getByRole("button", { name: `Abrir a entrada de ${dono}` }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: `Editar ${dono}` })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();

  const banner = page.getByRole("status").filter({ hasText: "Você tinha uma edição em andamento" });
  await expect(banner).toContainText(alvo);
  await banner.getByRole("button", { name: "Retomar edição" }).click();

  const retomada = page.getByRole("dialog");
  await expect(retomada.getByRole("heading", { name: `Editar ${alvo}` })).toBeVisible();
  await expect(retomada.getByText("sai ao gravar")).toBeVisible();
  await expect(retomada.getByText(`ID do Discord: ${discordDono}`)).toBeVisible();
  await expect(retomada.getByRole("heading", { name: "Adicionar pessoa à blacklist" })).toHaveCount(0);
});

test("falha ao abrir a entrada do conflito mantém o cadastro, e a espera aparece no aviso", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-falha-admin", u("rv-falha-chefe", project), { roles: ["admin"] });
  const existente = u("Existente Falha", project);
  const discord = discordId("rv-falha-d");
  const idExistente = await seed(page, { displayName: existente, identifiers: [{ kind: "discord_id", value: discord }] });
  const digitado = u("Cadastro Falha", project);
  await openBlacklist(page);

  const dialog = await openAdd(page);
  await dialog.getByLabel("Nome", { exact: true }).fill(digitado);
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();
  await expect(dialog.getByRole("alert")).toContainText("já está na blacklist");

  // A leitura da entrada existente demora e falha: o aviso mostra a espera, e o rascunho continua guardado.
  await page.route(new RegExp(`/api/admin/blacklist/${idExistente}$`), async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada ao abrir." }) });
  });
  await dialog.getByRole("button", { name: `Abrir a entrada de ${existente}` }).click();
  await expect(page.getByText("Abrindo a entrada…")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Você tinha um cadastro em andamento" })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Retomar cadastro" }).click();
  await expect(page.getByRole("dialog").getByLabel("Nome", { exact: true })).toHaveValue(digitado);
});

test("gravar a entrada aberta pelo conflito não apaga o cadastro pendente", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-pend-admin", u("rv-pend-chefe", project), { roles: ["admin"] });
  const existente = u("Existente Pendente", project);
  const discord = discordId("rv-pend-d");
  await seed(page, { displayName: existente, identifiers: [{ kind: "discord_id", value: discord }] });
  const digitado = u("Cadastro Pendente", project);
  await openBlacklist(page);

  const dialog = await openAdd(page);
  await dialog.getByLabel("Nome", { exact: true }).fill(digitado);
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();
  await dialog.getByRole("button", { name: `Abrir a entrada de ${existente}` }).click();

  const edicao = page.getByRole("dialog");
  await expect(edicao.getByRole("heading", { name: `Editar ${existente}` })).toBeVisible();
  await edicao.getByLabel("Texto do mural (opcional)", { exact: true }).fill("alteração feita enquanto há cadastro pendente");
  await edicao.getByRole("button", { name: "Revisar alterações" }).click();
  await edicao.getByRole("button", { name: "Confirmar e gravar" }).click();
  await expect(edicao).toBeHidden();

  const banner = page.getByRole("status").filter({ hasText: "Você tinha um cadastro em andamento" });
  await expect(banner).toContainText(digitado);
  await banner.getByRole("button", { name: "Retomar cadastro" }).click();
  await expect(page.getByRole("dialog").getByLabel("Nome", { exact: true })).toHaveValue(digitado);
});

test("tirar uma entrada que outra pessoa já tirou diz isso, sem o bloco de desbanir", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-ja-admin", u("rv-ja-chefe", project), { roles: ["admin"] });
  const nome = u("Ja Tirada", project);
  const id = await seed(page, { displayName: nome, identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);

  await rowAction(page, rowOf(page, nome), "Tirar da blacklist");
  const dialog = page.getByRole("dialog");
  // Enquanto o diálogo está aberto, outra pessoa tira a entrada.
  await page.request.delete(`/api/admin/blacklist/${id}`, { headers: { Origin: ORIGIN } });
  await dialog.getByRole("button", { name: "Tirar da blacklist" }).click();

  await expect(dialog.getByText("Essa entrada já foi tirada da blacklist.")).toBeVisible();
  await expect(dialog.getByText(/Desbana /)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Fechar e atualizar a lista" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowOf(page, nome)).toHaveCount(0);
});

test("diálogo de tirar foca Voltar, cabe na tela e não deixa o X cobrir o título, com nome sem espaço", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-largura-admin", u("rv-largura-chefe", project), { roles: ["admin"] });
  const nome = `Sem${RUN}${project === "mobile" ? "m" : "d"}${"x".repeat(88)}`;
  await seed(page, { displayName: nome, publicText: "Texto do mural para o diálogo de tirar", identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);

  await rowAction(page, rowOf(page, nome), "Tirar da blacklist");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeFocused();
  await expect(dialog.getByText("O texto do mural", { exact: false })).toBeVisible();

  const viewport = page.viewportSize()!;
  const caixa = await dialog.boundingBox();
  expect(caixa && caixa.x >= 0 && caixa.x + caixa.width <= viewport.width).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const titulo = await dialog.getByRole("heading").boundingBox();
  const fechar = await dialog.locator("[data-slot='dialog-close']").boundingBox();
  expect(titulo && fechar && titulo.x + titulo.width <= fechar.x + 1).toBe(true);
});

test("menu da linha com nome longo cabe na tela", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-menu-admin", u("rv-menu-chefe", project), { roles: ["admin"] });
  const nome = u("Nome longo para o menu da linha com bastante texto", project) + " ".repeat(0) + "palavra".repeat(4);
  await seed(page, { displayName: nome.slice(0, 100), identifiers: [{ kind: "common_nick", value: nome.slice(0, 100) }] });
  await openBlacklist(page);
  await search(page, nome.slice(0, 40));

  await actionsTrigger(rowOf(page, nome.slice(0, 100))).click();
  const item = page.getByRole("menuitem", { name: "Editar" });
  await expect(item).toBeVisible();
  const viewport = page.viewportSize()!;
  const caixa = await item.boundingBox();
  expect(caixa && caixa.x >= 0 && caixa.x + caixa.width <= viewport.width).toBe(true);
});

test("Fora da lista vazio tem texto próprio e nenhum botão de adicionar na lista", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "rv-vazio-admin", u("rv-vazio-chefe", project), { roles: ["admin"] });
  await page.route(/\/api\/admin\/blacklist\?.*status=removed/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [], nextCursor: null }) }));
  await openBlacklist(page);
  await page.getByRole("button", { name: "Fora da lista" }).click();
  await expect(page.getByText("Ninguém saiu da blacklist ainda.")).toBeVisible();
  // Só o botão do cabeçalho: o vazio de "Fora da lista" não oferece cadastrar.
  await expect(page.getByRole("button", { name: "Adicionar pessoa" })).toHaveCount(1);
});

test("Cancelar do cadastro aberto a partir de Membros volta para Membros", async ({ page }) => {
  const project = test.info().project.name;
  const membroUser = u("rv-volta-membro", project);
  await login(page, "rv-volta-membro", membroUser);
  await login(page, "rv-volta-chefe", u("rv-volta-chefe", project), { roles: ["admin"] });
  await page.goto("/admin/membros");
  await page.getByLabel("Buscar por nick ou usuário do Discord").fill(membroUser);
  await rowAction(page, page.getByRole("row").filter({ hasText: `@${membroUser}` }), "Adicionar à blacklist");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page).toHaveURL(/\/admin\/membros$/);
});

test("vindo de Membros, só cancelar aquele cadastro volta para lá: o conflito e os diálogos seguintes ficam na blacklist", async ({ page }) => {
  const project = test.info().project.name;
  const membro = u("rvvolta", project);
  await login(page, "rv-volta-membro", membro);
  await login(page, "rv-volta-admin", u("rv-volta-chefe", project), { roles: ["admin"] });
  const dono = u("Dono Volta", project);
  await seed(page, { displayName: dono, identifiers: [{ kind: "discord_id", value: discordId("rv-volta-membro") }] });

  const abrirPeloMembro = async (): Promise<Locator> => {
    await page.goto(`/admin/membros?busca=${encodeURIComponent(membro)}`);
    await rowAction(page, page.getByRole("row").filter({ hasText: membro }), "Adicionar à blacklist");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Adicionar pessoa à blacklist" })).toBeVisible();
    return dialog;
  };

  const cadastro = await abrirPeloMembro();
  await cadastro.getByRole("button", { name: "Cancelar" }).click();
  await expect(page).toHaveURL(/\/admin\/membros/);

  // Conflito: cancelar a entrada aberta não pode sair da tela, senão o cadastro guardado se perde.
  const segundo = await abrirPeloMembro();
  await segundo.getByRole("button", { name: "Adicionar à blacklist" }).click();
  await segundo.getByRole("button", { name: `Abrir a entrada de ${dono}` }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: `Editar ${dono}` })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: "Retomar cadastro" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/blacklist/);
});
