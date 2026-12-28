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
        cenario.roles = retry.roles;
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
  // Estado sem depender só da cor: o texto diz "Não saiu" e "Tirado".
  await expect(lista.getByText("Não saiu:", { exact: false })).toBeVisible();
  await expect(lista.getByText("Tirado", { exact: true })).toHaveCount(2);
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
  // A rolagem é da lista, dentro do diálogo: a lista é mais alta do que a área que ocupa.
  expect(await lista.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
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
  // O banimento segue valendo e o resultado continua na tela.
  await expect(dialog.getByRole("list", { name: "Cargos do banido" })).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});
