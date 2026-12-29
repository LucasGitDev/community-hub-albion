import { expect, test, type Locator, type Page } from "@playwright/test";
import { discordId, login, ORIGIN } from "./session";
import { actionsTrigger, rowAction } from "./row-actions";

/**
 * Blacklist no painel (TASK-114.02, BL3, BL4, BL7 e BL8). A tela é a única porta da staff para a lista: busca por
 * qualquer identificador, adicionar de fora e a partir de um membro, conflito que leva até a entrada, editar com
 * confirmação do que muda, e tirar. Cada teste prova algo que uma tela errada custaria: a staff tirar alguém da
 * lista sem ver o que sai, ou perder o que digitou quando a API recusa.
 *
 * O banco do e2e não é limpo entre rodadas: nomes e identificadores levam um sufixo único por rodada e projeto.
 */

const RUN = String(Date.now()).slice(-7);
const u = (name: string, project: string) => `${name}-${RUN}${project === "mobile" ? "m" : "d"}`;

/** Linha da lista pelo nome da entrada (o título da linha é o nome). */
/** Linha da lista pelo nome da entrada. Substring: o banimento grava o nome como `@usuario` quando o membro não tem nick. */
const rowOf = (page: Page, name: string): Locator => page.locator("li").filter({ has: page.getByRole("heading", { name }) });

/** Cadastro direto pela API, com a sessão da página (admin). Devolve o id da entrada. */
async function seed(page: Page, body: object): Promise<string> {
  const res = await page.request.post("/api/admin/blacklist", { data: body, headers: { Origin: ORIGIN } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { entry: { id: string } }).entry.id;
}

/** Id de um usuário do painel pelo usuário do Discord, pela lista de membros da API. */
async function userIdOf(page: Page, username: string): Promise<string> {
  const res = await page.request.get(`/api/admin/members?filter=todos&page=1&search=${encodeURIComponent(username)}`);
  const body = (await res.json()) as { members: { id: string; discordUsername: string }[] };
  const hit = body.members.find((m) => m.discordUsername === username);
  if (!hit) throw new Error(`e2e: membro ${username} não apareceu na lista`);
  return hit.id;
}

/** Abre a tela já com a lista carregada. */
async function openBlacklist(page: Page): Promise<void> {
  await page.goto("/admin/blacklist");
  await expect(page.getByRole("heading", { name: "Blacklist", exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Entradas da blacklist" }).or(page.getByText(/Ninguém nesta lista|Nenhuma entrada para/))).toBeVisible();
}

/** Busca na tela: espera a resposta da API para o termo, que chega depois do debounce. Sem isso a linha antiga vira alvo. */
async function search(page: Page, term: string): Promise<void> {
  const resposta = page.waitForResponse((r) => r.url().includes("/api/admin/blacklist?") && new URL(r.url()).searchParams.get("q") === term.trim());
  await page.getByLabel("Buscar na blacklist").fill(term);
  await resposta;
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("busca acha a entrada por cada tipo de identificador (nome, apelido, @, id do Discord e id no Albion)", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-busca-admin", u("bl-busca-chefe", project), { roles: ["admin"] });
  const nome = u("Entrada Busca", project);
  const nick = `NickBusca${RUN}${project === "mobile" ? "m" : "d"}`;
  const apelido = `ApelidoBusca${RUN}${project === "mobile" ? "m" : "d"}`;
  const handle = `hdl${RUN}${project === "mobile" ? "m" : "d"}`;
  const discord = discordId("bl-busca-d");
  const albion = `PID-${RUN}-${project}`;
  await seed(page, {
    displayName: nome,
    identifiers: [
      { kind: "game_nick", value: nick },
      { kind: "common_nick", value: apelido },
      { kind: "discord_handle", value: `@${handle}` },
      { kind: "discord_id", value: discord },
      { kind: "player_id", value: albion },
    ],
  });
  await openBlacklist(page);

  for (const termo of [nome, nick, apelido, `@${handle}`, discord, albion]) {
    await search(page, termo);
    await expect(rowOf(page, nome)).toBeVisible();
  }
  // O que a entrada mostra: cada identificador com o rótulo que a staff reconhece.
  await expect(rowOf(page, nome).getByText("ID no Albion:")).toBeVisible();
  await expect(rowOf(page, nome).getByText("@ do Discord:")).toBeVisible();
  // Busca sem coincidência: estado vazio com a saída, não uma lista velha.
  await search(page, `nada-${RUN}-zzz`);
  await expect(page.getByText(/Nenhuma entrada para/)).toBeVisible();
  await page.getByRole("button", { name: "Limpar busca e filtro" }).click();
  await expect(page.getByLabel("Buscar na blacklist")).toHaveValue("");
});

test("filtro separa 'Na lista', 'Fora da lista' e 'Todos', e quem tirou aparece fora da lista", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-filtro-admin", u("bl-filtro-chefe", project), { roles: ["admin"] });
  const nome = u("Entrada Filtro", project);
  const id = await seed(page, { displayName: nome, identifiers: [{ kind: "common_nick", value: nome }] });
  await page.request.delete(`/api/admin/blacklist/${id}`, { headers: { Origin: ORIGIN } });
  await openBlacklist(page);
  await search(page, nome);

  await page.getByRole("button", { name: "Na lista" }).click();
  await expect(rowOf(page, nome)).toHaveCount(0);
  await page.getByRole("button", { name: "Fora da lista" }).click();
  await expect(rowOf(page, nome)).toBeVisible();
  await expect(rowOf(page, nome).getByText(/Tirada em .* por /)).toBeVisible();
  await page.getByRole("button", { name: "Todos" }).click();
  await expect(rowOf(page, nome)).toBeVisible();
});

test("adicionar de fora grava a entrada com mural e nota separados, e avisa que o mural está desligado", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-novo-admin", u("bl-novo-chefe", project), { roles: ["admin"] });
  const nome = u("Pessoa de Fora", project);
  const discord = discordId("bl-novo-d");
  await openBlacklist(page);

  await page.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Adicionar pessoa à blacklist" })).toBeVisible();
  await dialog.getByLabel("Nome", { exact: true }).fill(nome);
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await expect(dialog.getByText(discord)).toBeVisible();

  // Os dois textos são campos separados, cada um com aviso próprio.
  await expect(dialog.getByText("O mural está desligado: este texto não aparece no Discord até ele ser ligado.")).toBeVisible();
  await expect(dialog.getByText("Só a staff e os admins veem. Nunca vai ao mural nem à timeline.")).toBeVisible();
  await dialog.getByLabel("Texto do mural (opcional)", { exact: true }).fill("Roubou o split de 12/09");
  await dialog.getByLabel("Nota interna (opcional)", { exact: true }).fill("saiu do evento sem avisar");
  await expect(dialog.getByText("23 de 500")).toBeVisible();
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();

  await expect(dialog).toBeHidden();
  await search(page, nome);
  const row = rowOf(page, nome);
  await expect(row.getByText("Roubou o split de 12/09")).toBeVisible();
  await expect(row.getByText("saiu do evento sem avisar")).toBeVisible();
  await expect(row.getByText(/Desde .* colocada por/)).toBeVisible();
});

test("adicionar a partir de um membro abre o cadastro com o nick, o @ e o id do Discord que o painel já conhece", async ({ page }) => {
  const project = test.info().project.name;
  const membroUser = u("bl-membro", project);
  // Nick do jogo: só letras e números, até 16 caracteres (regra do dev-login).
  const nick = `Mem${RUN}${project === "mobile" ? "m" : "d"}`;
  const membroDiscordId = await login(page, "bl-de-membro", membroUser, { gameNick: nick });
  await login(page, "bl-de-membro-chefe", u("bl-membro-chefe", project), { roles: ["admin"] });

  await page.goto("/admin/membros");
  await page.getByLabel("Buscar por nick ou usuário do Discord").fill(membroUser);
  const row = page.getByRole("row").filter({ hasText: `@${membroUser}` });
  await expect(row).toBeVisible();
  await rowAction(page, row, "Adicionar à blacklist");

  await expect(page).toHaveURL(/\/admin\/blacklist$/);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Adicionar pessoa à blacklist" })).toBeVisible();
  await expect(dialog.getByLabel("Nome", { exact: true })).toHaveValue(nick);
  await expect(dialog.getByText(`Nick do jogo: ${nick}`)).toBeVisible();
  await expect(dialog.getByText(`@ do Discord: ${membroUser}`)).toBeVisible();
  await expect(dialog.getByText(`ID do Discord: ${membroDiscordId}`)).toBeVisible();
  // O texto do mural começa vazio: nada foi copiado de lugar nenhum.
  await expect(dialog.getByLabel("Texto do mural (opcional)", { exact: true })).toHaveValue("");
});

test("conflito de identificador diz em qual entrada ele já está, e leva até ela sem perder o que foi digitado", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-conf-admin", u("bl-conf-chefe", project), { roles: ["admin"] });
  const existente = u("Entrada Antiga", project);
  const discord = discordId("bl-conf-d");
  await seed(page, { displayName: existente, identifiers: [{ kind: "discord_id", value: discord }] });
  await openBlacklist(page);

  await page.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  const digitado = u("Quem Digitou", project);
  await dialog.getByLabel("Nome", { exact: true }).fill(digitado);
  await dialog.getByLabel("Tipo do identificador").selectOption("discord_id");
  await dialog.getByLabel("Valor do identificador").fill(discord);
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await dialog.getByLabel("Texto do mural (opcional)", { exact: true }).fill("texto que não pode sumir");
  await dialog.getByRole("button", { name: "Adicionar à blacklist" }).click();

  await expect(dialog.getByRole("alert")).toContainText(`ID do Discord ${discord} já está na blacklist, na entrada "${existente}".`);
  await expect(dialog.getByLabel("Nome", { exact: true })).toHaveValue(digitado);
  await expect(dialog.getByLabel("Texto do mural (opcional)", { exact: true })).toHaveValue("texto que não pode sumir");

  await dialog.getByRole("button", { name: `Abrir a entrada de ${existente}` }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: `Editar ${existente}` })).toBeVisible();
  // O rascunho não se perde: a tela guarda e oferece retomar.
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Você tinha um cadastro em andamento" })).toBeVisible();
  await page.getByRole("button", { name: "Retomar cadastro" }).click();
  await expect(page.getByRole("dialog").getByLabel("Nome", { exact: true })).toHaveValue(digitado);
});

test("editar mostra antes e depois do texto do mural e não mostra o valor da nota interna", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-edit-admin", u("bl-edit-chefe", project), { roles: ["admin"] });
  const nome = u("Entrada Editar", project);
  await seed(page, { displayName: nome, publicText: "texto antigo do mural", internalNote: "nota secreta", identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);

  await rowAction(page, rowOf(page, nome), "Editar");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Texto do mural (opcional)", { exact: true }).fill("texto novo do mural");
  await dialog.getByLabel("Nota interna (opcional)", { exact: true }).fill("outra nota");
  await dialog.getByRole("button", { name: "Revisar alterações" }).click();

  await expect(dialog.getByRole("heading", { name: "Confirmar alterações" })).toBeVisible();
  await expect(dialog.getByText(`Em ${nome}`)).toBeVisible();
  // Antes e depois do mural em blocos separados, e a nota só como "alterada".
  await expect(dialog.getByText("Antes", { exact: true })).toBeVisible();
  await expect(dialog.getByText("texto antigo do mural", { exact: true })).toBeVisible();
  await expect(dialog.getByText("texto novo do mural", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Nota interna: alterada")).toBeVisible();
  await expect(dialog.getByText("outra nota")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Confirmar e gravar" }).click();

  await expect(dialog).toBeHidden();
  await expect(rowOf(page, nome).getByText("texto novo do mural")).toBeVisible();
});

test("tirar pede confirmação, a entrada sai da lista e fica no histórico com quem tirou", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-tirar-admin", u("bl-tirar-chefe", project), { roles: ["admin"] });
  const nome = u("Entrada Tirar", project);
  await seed(page, { displayName: nome, identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);

  await rowAction(page, rowOf(page, nome), "Tirar da blacklist");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Tirar ${nome} da blacklist?` })).toBeVisible();
  await expect(dialog.getByText("Ela fica no histórico, com quem tirou e quando", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Tirar da blacklist" }).click();

  await expect(dialog).toBeHidden();
  await expect(rowOf(page, nome)).toHaveCount(0);
  await page.getByRole("button", { name: "Fora da lista" }).click();
  await expect(rowOf(page, nome).getByText(/Tirada em .* por /)).toBeVisible();
  // Quem tirou pode voltar a pessoa à lista: "Adicionar de novo" cria uma entrada nova com os mesmos dados.
  await rowAction(page, rowOf(page, nome), "Adicionar de novo");
  await expect(page.getByRole("dialog").getByLabel("Nome", { exact: true })).toHaveValue(nome);
});

test("erro ao carregar a lista tem tentar de novo, e a lista volta quando a API responde", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-erro-admin", u("bl-erro-chefe", project), { roles: ["admin"] });
  let falhas = 1;
  await page.route(/\/api\/admin\/blacklist\?/, (route) => {
    if (falhas > 0) {
      falhas -= 1;
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada na blacklist." }) });
    }
    return route.continue();
  });
  await page.goto("/admin/blacklist");
  await expect(page.getByRole("alert")).toContainText("Falha simulada na blacklist.");
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Entradas da blacklist" }).or(page.getByText(/Ninguém nesta lista/))).toBeVisible();
});

test("enquanto a lista carrega, mostra o esqueleto rotulado e troca pela lista quando a API responde", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-carga-admin", u("bl-carga-chefe", project), { roles: ["admin"] });
  // Segura a resposta da lista: a tela precisa mostrar o esqueleto, não o vazio nem uma lista velha.
  let liberar: () => void = () => {};
  const segurada = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  await page.route(/\/api\/admin\/blacklist\?/, async (route) => {
    await segurada;
    return route.continue();
  });
  await page.goto("/admin/blacklist");
  await expect(page.getByText("Carregando a blacklist", { exact: true })).toBeAttached();
  await expect(page.getByText(/Ninguém nesta lista|Nenhuma entrada para/)).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Entradas da blacklist" })).toHaveCount(0);

  liberar();
  await expect(page.getByText("Carregando a blacklist", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Entradas da blacklist" }).or(page.getByText(/Ninguém nesta lista/))).toBeVisible();
});

test("entrada de staff não pode ser editada por outra staff: a recusa aparece e o formulário continua preenchido", async ({ page }) => {
  const project = test.info().project.name;
  // Staff A é banida pelo admin (a entrada nasce vinculada a ela); staff B, ainda ativa, tenta editar a entrada.
  const staffA = u("bl-staff-a", project);
  const staffB = u("bl-staff-b", project);
  await login(page, "bl-prot-a", staffA, { roles: ["staff"] });
  await login(page, "bl-prot-b", staffB, { roles: ["staff"] });
  await login(page, "bl-prot-chefe", u("bl-prot-chefe", project), { roles: ["admin"] });
  const alvo = await userIdOf(page, staffA);
  const banida = await page.request.post(`/api/admin/members/${alvo}/ban`, { data: { reason: "teste de proteção" }, headers: { Origin: ORIGIN } });
  expect(banida.status()).toBe(200);
  const banidaBody = (await banida.json()) as { blacklist: { entryId: string | null } };
  expect(banidaBody.blacklist.entryId).toBeTruthy();

  await login(page, "bl-prot-b", staffB, { roles: ["staff"] });
  await openBlacklist(page);
  await search(page, staffA);
  const row = page.locator("li").filter({ has: page.getByText(staffA, { exact: false }) }).first();
  await expect(row).toBeVisible();
  await rowAction(page, row, "Editar");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nota interna (opcional)", { exact: true }).fill("tentativa da outra staff");
  await dialog.getByRole("button", { name: "Revisar alterações" }).click();
  await dialog.getByRole("button", { name: "Confirmar e gravar" }).click();

  await expect(dialog.getByRole("alert")).toContainText("Só um admin mexe na nota ou nos identificadores");
  await expect(dialog.getByRole("button", { name: "Confirmar e gravar" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Voltar ao formulário" }).click();
  await expect(dialog.getByLabel("Nota interna (opcional)", { exact: true })).toHaveValue("tentativa da outra staff");
});

test("ações da linha abrem por teclado com foco no botão de ações e alvo de 44px no celular", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-teclado-admin", u("bl-teclado-chefe", project), { roles: ["admin"] });
  const nome = u("Entrada Teclado", project);
  await seed(page, { displayName: nome, identifiers: [{ kind: "common_nick", value: nome }] });
  await openBlacklist(page);
  await search(page, nome);
  const trigger = actionsTrigger(rowOf(page, nome));
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Editar" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  if (project === "mobile") {
    const box = await trigger.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
  }
  // Nada estoura a largura da tela, nem com nome longo.
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

/** Situação do mural pela rota de leitura (TASK-114.03). Sem bot no e2e, o padrão é desligado; os outros estados vêm de `page.route`. */
test("situação do mural: desligado diz o motivo; ligado, com erro e sem leitura aparecem na linha e nos diálogos", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-mural-admin", u("bl-mural-chefe", project), { roles: ["admin"] });
  const iso = "2026-12-28T12:00:00.000Z";

  await openBlacklist(page);
  await expect(page.getByText("Mural desligado. O bot do Discord está desligado, então o mural não roda.")).toBeVisible();

  await page.route("**/api/admin/blacklist/mural", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mural: { state: "ok", syncedAt: iso, count: 2 } }) }));
  await page.reload();
  await expect(page.getByText(/^Mural ligado: 2 pessoas no canal, sincronizado às/)).toBeVisible();
  await page.getByRole("button", { name: "Adicionar pessoa" }).click();
  await expect(page.getByRole("dialog").getByText("Quem vê o canal também vê o nome e os nicks do jogo, mesmo sem texto.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route("**/api/admin/blacklist/mural", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ mural: { state: "error", reason: "O bot não tem permissão no canal do mural.", lastAttemptAt: iso, lastOkAt: null } }),
    }),
  );
  await page.reload();
  await expect(page.getByText(/^Mural com erro\. O bot não tem permissão no canal do mural\./)).toBeVisible();
  await expect(page.getByText(/nenhuma sincronização deu certo ainda/)).toBeVisible();

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route("**/api/admin/blacklist/mural", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada." }) }));
  await page.reload();
  await expect(page.getByText("Situação do mural indisponível agora.")).toBeVisible();
  await page.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Outras pessoas veem este texto no mural do Discord quando ele estiver ligado.")).toBeVisible();
  await expect(dialog.getByText(/desligado/)).toHaveCount(0);
});
