import { expect, test, type Page } from "@playwright/test";
import { login, ORIGIN } from "./session";

/**
 * Tela Acessos (TASK-052.03), no navegador. Um teste por critério: o que a tela mostra e o que a API grava.
 * Roda em desktop (1440) e celular (390), claro e escuro. Capturas com o diálogo parado, em `test-results`.
 */

const RUN = String(Date.now()).slice(-7);

/** Entra como `username` e devolve o id interno da sessão (o que a API usa nas rotas de capacidade). */
async function quem(page: Page, index: string, username: string, roles: ("member" | "admin")[] = []): Promise<string> {
  await login(page, index, username, { roles });
  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);
  return (await me.json()).user.id as string;
}

/** Troca o conjunto de capacidades pela API, com a sessão atual (precisa ser admin). */
async function darCapacidades(page: Page, userId: string, capabilities: string[]): Promise<void> {
  const res = await page.request.put(`/api/admin/users/${userId}/capabilities`, { data: { capabilities }, headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(200);
}

/** Abre a pessoa pela busca. */
async function abrir(page: Page, nome: string): Promise<void> {
  await busca(page).fill(nome);
  await page.getByRole("link", { name: new RegExp(`@${nome}`) }).click();
  await expect(page.getByRole("heading", { name: nome, level: 2 })).toBeVisible();
  // A busca fica com o nome aberto: sem limpar, a lista esconderia as outras pessoas dos próximos passos.
  await busca(page).fill("");
}

const caixa = (page: Page, nome: RegExp) => page.getByRole("checkbox", { name: nome });
const busca = (page: Page) => page.getByLabel("Buscar pessoa por nick ou usuário do Discord");

/** Captura com o diálogo parado: no meio da animação ele sai transparente. */
async function foto(page: Page, nome: string, tema: string): Promise<void> {
  if ((await page.getByRole("dialog").count()) > 0) {
    await expect.poll(() => page.getByRole("dialog").evaluate((node) => node.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
  }
  await page.screenshot({ path: test.info().outputPath(`${nome}-${tema}-1440.png`), fullPage: true });
}

for (const tema of ["claro", "escuro"] as const) {
  test.describe(`tema ${tema}`, () => {
    const t = tema === "claro" ? "1" : "2";
    const u = (name: string) => `${name}-${RUN}${tema}`;

    test.beforeEach(async ({ page }) => {
      test.skip(test.info().project.name === "mobile", "Tela de admin: conferida só no computador.");
      await page.addInitScript((valor) => localStorage.setItem("albion-hub:theme", valor), tema === "claro" ? "light" : "dark");
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    test("admin acha a pessoa pelo nome, aplica Staff, ajusta, salva e recarrega (AC1, AC2)", async ({ page }) => {
      const alvo = u("acc-staff");
      const alvoId = await quem(page, t + "10", alvo);
      await quem(page, t + "11", u("acc-chefe"), ["admin"]);
      await page.goto("/admin/acessos");
      await abrir(page, alvo);

      await page.getByRole("button", { name: "Aplicar Staff" }).click();
      await expect(caixa(page, /^Pagar saques/)).toBeChecked();
      await caixa(page, /^Pagar saques/).uncheck();
      await expect(page.getByRole("region", { name: "Mudanças pendentes" })).toContainText("17 permissões entram, 0 saem");
      // A barra acompanha a rolagem: com a lista de caixas maior que a janela, Salvar segue à vista no topo da página.
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.getByRole("button", { name: "Salvar" })).toBeInViewport();
      await foto(page, "barra-de-salvar", tema);
      await page.getByRole("button", { name: "Salvar" }).click();
      await expect(page.getByText(`Permissões de ${alvo} salvas`)).toBeVisible();
      // A tela remonta depois de salvar: o foco volta para o nome da pessoa, não para o início da página.
      await expect(page.getByRole("heading", { name: alvo, level: 2 })).toBeFocused();
      // Tirar permissão diz qual sai antes de salvar.
      await caixa(page, /^Editar membros/).uncheck();
      await expect(page.getByRole("region", { name: "Mudanças pendentes" })).toContainText("Sai: Editar membros");
      await page.getByRole("button", { name: "Descartar" }).click();
      // Sem a caixa, o conjunto não está inteiro: a marca Staff sai e o resumo é a contagem (AC9).
      await expect(page.getByText(`@${alvo} · 17 permissões`)).toBeVisible();

      await page.reload();
      await expect(page.getByText(`@${alvo} · 17 permissões`)).toBeVisible();
      await expect(caixa(page, /^Pagar saques/)).not.toBeChecked();
      await expect(caixa(page, /^Editar membros/)).toBeChecked();
      await foto(page, "detalhe-staff-ajustado", tema);

      // A API tem o que a tela mostrou: o conjunto gravado sem a caixa desmarcada.
      const gravado = (await (await page.request.get(`/api/admin/users/${alvoId}/capabilities`)).json()) as { capabilities: string[] };
      expect(gravado.capabilities).not.toContain("withdrawals:pay");
      expect(gravado.capabilities).toContain("withdrawals:approve");
    });

    test("marcar uma capacidade marca o que ela exige e diz isso (AC1)", async ({ page }) => {
      const alvo = u("acc-req");
      await quem(page, t + "12", alvo);
      await quem(page, t + "13", u("acc-chefe-req"), ["admin"]);
      await page.goto("/admin/acessos");
      await abrir(page, alvo);

      await caixa(page, /^Banir membros/).check();
      await expect(caixa(page, /^Ver membros/)).toBeChecked();
      await expect(page.getByRole("status").filter({ hasText: "Marcou também" })).toContainText("Marcou também Ver membros");
      // Desmarcar a exigida tira junto quem depende dela, e a tela diz o que saiu (AC1).
      await caixa(page, /^Ver membros/).uncheck();
      await expect(caixa(page, /^Ver membros/)).not.toBeChecked();
      await expect(caixa(page, /^Banir membros/)).not.toBeChecked();
      await expect(page.getByRole("status").filter({ hasText: "Desmarcou também" })).toContainText("Desmarcou também Banir membros");
    });

    test("falha ao salvar mantém o que foi marcado e mostra o motivo da API (AC4)", async ({ page }) => {
      const alvo = u("acc-erro");
      const alvoId = await quem(page, t + "14", alvo);
      await quem(page, t + "15", u("acc-chefe-erro"), ["admin"]);
      await page.route(`**/api/admin/users/${alvoId}/capabilities`, (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "Motivo de teste da API." }) })
          : route.continue(),
      );
      await page.goto("/admin/acessos");
      await abrir(page, alvo);

      await page.getByRole("button", { name: "Aplicar Caller" }).click();
      await page.getByRole("button", { name: "Salvar" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Motivo de teste da API." })).toBeVisible();
      await expect(caixa(page, /^Conduzir os próprios eventos/)).toBeChecked();
      await expect(page.getByRole("region", { name: "Mudanças pendentes" })).toBeVisible();
      await foto(page, "erro-ao-salvar", tema);
    });

    test("trocar de pessoa ou sair com mudança pede confirmação antes de perder (AC3)", async ({ page }) => {
      const alvo = u("acc-saida");
      const outro = u("acc-outro");
      await quem(page, t + "16", alvo);
      await quem(page, t + "17", outro);
      await quem(page, t + "18", u("acc-chefe-saida"), ["admin"]);
      await page.goto("/admin/acessos");
      await abrir(page, alvo);
      await page.getByRole("button", { name: "Aplicar Caller" }).click();

      const trocar = async () => {
        await page.getByRole("link", { name: new RegExp(`@${outro}`) }).click();
      };
      const dialogo = page.getByRole("dialog");
      await trocar();
      await expect(dialogo.getByRole("heading", { name: "Trocar de pessoa sem salvar?" })).toBeVisible();
      await foto(page, "confirmacao-saida", tema);
      await page.getByRole("button", { name: "Continuar editando" }).click();
      await expect(dialogo).toHaveCount(0);
      await expect(caixa(page, /^Conduzir os próprios eventos/)).toBeChecked();

      await trocar();
      await expect(dialogo.getByRole("heading", { name: "Trocar de pessoa sem salvar?" })).toBeVisible();
      await page.getByRole("button", { name: "Trocar e descartar" }).click();
      await expect(dialogo).toHaveCount(0);

      // Sair da tela com mudança: o menu da área pessoal pede a mesma confirmação.
      await page.getByRole("link", { name: new RegExp(`@${outro}`) }).click();
      await page.getByRole("button", { name: "Aplicar Caller" }).click();
      await page.getByRole("link", { name: "Carteira" }).first().click();
      await expect(dialogo.getByRole("heading", { name: "Sair sem salvar?" })).toBeVisible();
      await page.getByRole("button", { name: "Sair e descartar" }).click();
      await expect(page).toHaveURL(/\/carteira$/);
    });

    test("admin aparece com acesso total e sem caixas; tornar admin pede confirmação (AC5)", async ({ page }) => {
      const alvo = u("acc-admin");
      await quem(page, t + "19", alvo);
      await quem(page, t + "20", u("acc-chefe-admin"), ["admin"]);
      await page.goto("/admin/acessos");
      await abrir(page, alvo);
      await page.getByRole("button", { name: "Tornar admin" }).click();
      await expect(page.getByRole("dialog").getByRole("heading", { name: `Tornar ${alvo} admin?` })).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "Tornar admin" }).click();
      await expect(page.getByText(`${alvo} agora é admin.`)).toBeVisible();
      await expect(page.getByText(`@${alvo} · Acesso total`)).toBeVisible();
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await foto(page, "admin-acesso-total", tema);
    });

    test("o último admin não pode ser tirado, e a tela diz por quê (AC5)", async ({ page }) => {
      const chefeId = await quem(page, t + "21", u("acc-unico"), ["admin"]);
      await page.route("**/api/admin/users", async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { users: { id: string; roles: string[] }[] };
        // Só o admin da sessão é admin nesta resposta: a regra da tela vale para o caso de um só.
        body.users = body.users.map((p) => ({ ...p, roles: p.roles.filter((r) => r !== "admin" || p.id === chefeId) }));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
      await page.goto(`/admin/acessos?pessoa=${chefeId}`);
      await expect(page.getByText("É o último admin.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Tirar admin" })).toBeDisabled();
    });

    test("tirar o próprio admin pede confirmação explícita (AC5)", async ({ page }) => {
      await quem(page, t + "23", u("acc-outro-admin"), ["admin"]);
      // Entrar por último: o outro admin trocaria a sessão da página e a tela mostraria a pessoa errada.
      const meuId = await quem(page, t + "22", u("acc-eu"), ["admin"]);
      await page.goto(`/admin/acessos?pessoa=${meuId}`);
      await page.getByRole("button", { name: "Tirar admin" }).click();
      const dialogo = page.getByRole("dialog");
      await expect(dialogo.getByRole("heading", { name: "Tirar o seu próprio admin?" })).toBeVisible();
      await expect(dialogo.getByRole("button", { name: "Tirar meu admin" })).toBeDisabled();
      await dialogo.getByRole("checkbox").check();
      await expect(dialogo.getByRole("button", { name: "Tirar meu admin" })).toBeEnabled();
      await dialogo.getByRole("button", { name: "Cancelar" }).click();
      await expect(page.getByText("Acesso total.")).toBeVisible();
    });

    test("quem não é admin não vê o item e recebe acesso negado pelo endereço direto (AC6)", async ({ page }) => {
      await quem(page, t + "24", u("acc-membro"));
      await page.goto("/carteira");
      await expect(page.getByRole("link", { name: "Acessos", exact: true })).toHaveCount(0);
      await page.goto("/admin/acessos");
      await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Acessos" })).toHaveCount(0);
    });

    test("o endereço antigo /admin/papeis leva para Acessos (AC8)", async ({ page }) => {
      await quem(page, t + "25", u("acc-redir-chefe"), ["admin"]);
      await page.goto("/admin/papeis");
      await expect(page).toHaveURL(/\/admin\/acessos$/);
      await expect(page.getByRole("heading", { name: "Acessos", level: 1 })).toBeVisible();
    });

    test("busca vazia diz que ninguém bate e deixa limpar (AC1)", async ({ page }) => {
      await quem(page, t + "26", u("acc-busca"), ["admin"]);
      await page.goto("/admin/acessos");
      await expect(page.getByRole("link", { name: new RegExp(`@${u("acc-busca")}`) })).toBeVisible();
      await foto(page, "lista", tema);
      await page.getByLabel("Buscar pessoa por nick ou usuário do Discord").fill("zzz-sem-ninguem-" + RUN);
      await expect(page.getByText(/^Ninguém com/)).toBeVisible();
      await foto(page, "vazio-busca", tema);
      await page.getByRole("button", { name: "Limpar busca" }).click();
      await expect(page.getByLabel("Buscar pessoa por nick ou usuário do Discord")).toHaveValue("");
    });

    test("pessoa com uma capacidade só chega à ação pelo menu: fila de saques para quem recusa (AC7)", async ({ page }) => {
      const alvo = u("acc-recusa");
      const alvoId = await quem(page, t + "27", alvo);
      await quem(page, t + "28", u("acc-chefe-recusa"), ["admin"]);
      await darCapacidades(page, alvoId, ["withdrawals:reject"]);
      await quem(page, t + "27", alvo);
      await page.goto("/carteira");
      await page.getByRole("link", { name: "Fila de saques" }).first().click();
      await expect(page.getByRole("heading", { name: "Fila de saques", level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: "Aprovar saque" })).toHaveCount(0);
    });

    test("pessoa que só divide chega à Central sem o botão de criar (AC7)", async ({ page }) => {
      const alvo = u("acc-divide");
      const alvoId = await quem(page, t + "29", alvo);
      await quem(page, t + "30", u("acc-chefe-divide"), ["admin"]);
      await darCapacidades(page, alvoId, ["splits:manage"]);
      await quem(page, t + "29", alvo);
      await page.goto("/carteira");
      await page.getByRole("link", { name: "Central de eventos" }).first().click();
      await expect(page.getByRole("heading", { name: "Central de eventos", level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: "Criar evento" })).toHaveCount(0);
    });
  });
}
