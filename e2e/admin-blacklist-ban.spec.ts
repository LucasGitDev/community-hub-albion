import { expect, test, type Locator, type Page } from "@playwright/test";
import { discordId, login, ORIGIN } from "./session";
import { rowAction } from "./row-actions";

/**
 * Blacklist e banimento (TASK-114.02, BL2, BL3 e BL7). Banir cria a entrada na mesma operação e o diálogo mostra
 * o que entrou e o que ficou de fora. O texto do mural é escolha de quem bane, vazio por padrão. Banido não sai da
 * blacklist: quem tenta tirar é recusado com o caminho até o membro. Membro e caller não chegam à tela nem à API.
 */

const RUN = String(Date.now()).slice(-7);
const u = (name: string, project: string) => `${name}-${RUN}${project === "mobile" ? "m" : "d"}`;

/** Linha da lista pelo nome da entrada. Substring: o banimento grava o nome como `@usuario` quando o membro não tem nick. */
const rowOf = (page: Page, name: string): Locator => page.locator("li").filter({ has: page.getByRole("heading", { name }) });

/** Busca na tela: espera a resposta da API para o termo, que chega depois do debounce. */
async function search(page: Page, term: string): Promise<void> {
  const resposta = page.waitForResponse((r) => r.url().includes("/api/admin/blacklist?") && new URL(r.url()).searchParams.get("q") === term.trim());
  await page.getByLabel("Buscar na blacklist").fill(term);
  await resposta;
}

/** Id do usuário do painel pelo @ do Discord, pela lista de membros da API. */
async function userIdOf(page: Page, username: string): Promise<string> {
  const res = await page.request.get(`/api/admin/members?filter=todos&page=1&search=${encodeURIComponent(username)}`);
  const body = (await res.json()) as { members: { id: string; discordUsername: string }[] };
  const hit = body.members.find((m) => m.discordUsername === username);
  if (!hit) throw new Error(`e2e: membro ${username} não apareceu na lista`);
  return hit.id;
}

/** Abre o diálogo de banir a partir da linha do membro, pela tela de membros. */
async function openBan(page: Page, username: string): Promise<Locator> {
  await page.goto("/admin/membros");
  await page.getByLabel("Buscar por nick ou usuário do Discord").fill(username);
  const row = page.getByRole("row").filter({ hasText: `@${username}` });
  await expect(row).toBeVisible();
  await rowAction(page, row, "Banir");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /^Banir / })).toBeVisible();
  return dialog;
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("banir sem texto do mural: o diálogo diz que a pessoa entrou na blacklist, e o mural fica vazio", async ({ page }) => {
  const project = test.info().project.name;
  const alvo = u("bl-ban-sem-texto", project);
  await login(page, "bl-ban1-alvo", alvo);
  await login(page, "bl-ban1-chefe", u("bl-ban1-chefe", project), { roles: ["admin"] });

  const dialog = await openBan(page, alvo);
  // O texto do mural começa vazio e não é copiado do motivo (BL7).
  const mural = dialog.getByLabel("Texto do mural (opcional)");
  await expect(mural).toHaveValue("");
  await expect(dialog.getByText("Só a staff vê: fica no histórico do membro e na nota da blacklist, nunca no mural.")).toBeVisible();
  await dialog.getByLabel("Motivo do banimento").fill("saiu do split sem devolver a prata");
  await dialog.getByRole("button", { name: /^Banir / }).click();

  await expect(dialog.getByText(`${alvo} entrou na blacklist.`)).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();

  await page.goto("/admin/blacklist");
  await search(page, alvo);
  const row = rowOf(page, alvo);
  await expect(row.getByText("Veio de banimento")).toBeVisible();
  // Sem mural, o campo some em vez de reservar uma coluna com "Sem texto".
  await expect(row.getByText("Sem texto no mural")).toHaveCount(0);
  await expect(row.getByText("Texto do mural", { exact: true })).toHaveCount(0);
  await expect(row.getByText("saiu do split sem devolver a prata")).toBeVisible();
});

test("banir com texto do mural guarda o texto público, e o motivo continua só como nota interna", async ({ page }) => {
  const project = test.info().project.name;
  const alvo = u("bl-ban-com-texto", project);
  await login(page, "bl-ban2-alvo", alvo);
  await login(page, "bl-ban2-chefe", u("bl-ban2-chefe", project), { roles: ["admin"] });
  const texto = `Aviso para o canal ${RUN}`;
  const motivo = `motivo só interno ${RUN}`;

  const dialog = await openBan(page, alvo);
  await dialog.getByLabel("Texto do mural (opcional)").fill(texto);
  await dialog.getByLabel("Motivo do banimento").fill(motivo);
  await dialog.getByRole("button", { name: /^Banir / }).click();

  await expect(dialog.getByText(`Texto do mural guardado: "${texto}".`)).toBeVisible();
  await expect(dialog.getByText("O mural está desligado: este texto não aparece no Discord até ele ser ligado.")).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();

  await page.goto("/admin/blacklist");
  await search(page, alvo);
  const row = rowOf(page, alvo);
  await expect(row.getByText(texto)).toBeVisible();
  await expect(row.getByText(motivo)).toBeVisible();
  // O motivo não vira mural: cada texto cai no seu campo, o do mural e o da nota.
  await expect(row.locator("dd").filter({ hasText: texto })).toHaveCount(1);
  await expect(row.locator("dd").filter({ hasText: motivo })).toHaveCount(1);
  await expect(row.locator("dd").filter({ hasText: motivo })).not.toContainText(texto);
});

test("ficou de fora: o banimento mostra o identificador que já estava em outra entrada, e por quê", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-ban3-chefe", u("bl-ban3-chefe", project), { roles: ["admin"] });
  const nick = `Disputa${RUN}${project === "mobile" ? "m" : "d"}`;
  const outra = u("Outra Entrada", project);
  // Outra pessoa já tem o nick do jogo, com um id de Discord diferente: não é a mesma pessoa, e o nick fica de fora.
  await page.request.post("/api/admin/blacklist", {
    data: { displayName: outra, identifiers: [{ kind: "game_nick", value: nick }, { kind: "discord_id", value: discordId("bl-ban3-outro") }] },
    headers: { Origin: ORIGIN },
  });
  const alvo = u("bl-ban3-alvo", project);
  await login(page, "bl-ban3-alvo", alvo, { gameNick: nick });
  // O login do membro trocou a sessão da página: volta a ser o admin antes de abrir Membros.
  await login(page, "bl-ban3-chefe", u("bl-ban3-chefe", project), { roles: ["admin"] });

  const dialog = await openBan(page, alvo);
  await dialog.getByLabel("Motivo do banimento").fill("teste de ficou de fora");
  await dialog.getByRole("button", { name: /^Banir / }).click();

  await expect(dialog.getByText("Ficou de fora", { exact: true })).toBeVisible();
  await expect(dialog.getByText(new RegExp(`${nick} já está na entrada "${outra}"`))).toBeVisible();
  await expect(dialog.getByText("Nada foi sobrescrito.", { exact: false })).toBeVisible();
});

test("banido não sai da blacklist: tirar é recusado, e o diálogo leva ao membro para desbanir", async ({ page }) => {
  const project = test.info().project.name;
  const alvo = u("bl-ban4-alvo", project);
  await login(page, "bl-ban4-alvo", alvo);
  await login(page, "bl-ban4-chefe", u("bl-ban4-chefe", project), { roles: ["admin"] });
  const res = await page.request.post(`/api/admin/members/${await userIdOf(page, alvo)}/ban`, { data: { reason: "para ver que não sai" }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(200);

  await page.goto("/admin/blacklist");
  await search(page, alvo);
  const row = rowOf(page, alvo);
  await expect(row).toBeVisible();
  await rowAction(page, row, "Tirar da blacklist");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Tirar da blacklist" }).click();

  // Banida: o bloco de recusa diz para desbanir e leva ao membro, num bloco só.
  await expect(dialog.getByRole("alert")).toContainText(/Desbana .+ antes\./);
  await expect(dialog.getByRole("link", { name: /^Abrir .+ em Membros$/ })).toBeVisible();
  // A entrada continua na lista: nada saiu.
  await dialog.getByRole("link", { name: /^Abrir .+ em Membros$/ }).click();
  await expect(page).toHaveURL(/\/admin\/membros\?busca=/);
  await expect(page.getByLabel("Buscar por nick ou usuário do Discord")).not.toHaveValue("");
  await expect(page.getByRole("row").filter({ hasText: `@${alvo}` })).toBeVisible();
});

test("membro e caller não chegam à blacklist: a tela mostra acesso negado e a API responde 403", async ({ page }) => {
  const project = test.info().project.name;
  for (const [index, name, roles] of [
    ["bl-acesso-membro", u("bl-acesso-membro", project), []],
    ["bl-acesso-caller", u("bl-acesso-caller", project), ["caller"]],
  ] as const) {
    await login(page, index, name, { roles: [...roles] });
    await page.goto("/admin/blacklist");
    await expect(page.getByRole("heading", { name: "Acesso negado", exact: true })).toBeVisible();
    expect((await page.request.get("/api/admin/blacklist")).status()).toBe(403);
    expect((await page.request.post("/api/admin/blacklist", { data: {}, headers: { Origin: ORIGIN } })).status()).toBe(403);
    // O item de menu não aparece para quem não pode ver a tela.
    await page.goto("/carteira");
    await expect(page.locator("a[href='/admin/blacklist']").filter({ visible: true })).toHaveCount(0);
  }
});

test("staff e admin veem o item Blacklist na Gestão", async ({ page }) => {
  const project = test.info().project.name;
  await login(page, "bl-menu-staff", u("bl-menu-staff", project), { roles: ["staff"] });
  await page.goto("/carteira");
  await expect(page.locator("a[href='/admin/blacklist']").filter({ visible: true }).first()).toBeVisible();
  await login(page, "bl-menu-admin", u("bl-menu-admin", project), { roles: ["admin"] });
  await page.goto("/carteira");
  await expect(page.locator("a[href='/admin/blacklist']").filter({ visible: true }).first()).toBeVisible();
});
