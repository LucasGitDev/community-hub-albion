import { expect, test, type Page } from "@playwright/test";
import { login, ORIGIN } from "./session";
import { rowAction } from "./row-actions";

/**
 * Permissões por pessoa (TASK-052.02), na tela. O que cada teste prova: quem tem só a capacidade certa vê
 * só o que ela libera. Banir sem `blacklist:manage` não mostra o mural nem a seção da blacklist; abrir saque
 * sem `settle` em Withdrawal não oferece "já paguei no jogo".
 *
 * Capacidades vão pela API (PUT), com a sessão de um admin. Cada tema (claro e escuro) e cada largura
 * (1440 e 390) gera uma captura em `test-results`, para a revisão visual.
 */

const RUN = String(Date.now()).slice(-7);

/** Entra como `username` e devolve o id interno da sessão (o que a API usa nas rotas de capacidade). */
async function quem(page: Page, index: string, username: string, roles: ("member" | "admin")[] = []): Promise<string> {
  await login(page, index, username, { roles });
  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);
  return (await me.json()).user.id as string;
}

/** Troca as capacidades de uma pessoa. Quem chama precisa ser admin na sessão atual. */
async function darCapacidades(page: Page, userId: string, capabilities: string[]): Promise<void> {
  const res = await page.request.put(`/api/admin/users/${userId}/capabilities`, {
    data: { capabilities },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(200);
}

/** Largura da captura: 1440 no desktop, 390 no mobile (o projeto mobile já é 400; a captura pede 390). */
async function largura(page: Page): Promise<void> {
  await page.setViewportSize({ width: test.info().project.name === "mobile" ? 390 : 1440, height: 900 });
}

async function foto(page: Page, nome: string, tema: string): Promise<void> {
  const largura = test.info().project.name === "mobile" ? 390 : 1440;
  // Foto só com o diálogo parado: no meio da animação ele sai transparente.
  await expect.poll(() => page.getByRole("dialog").evaluate((node) => node.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
  await page.screenshot({ path: test.info().outputPath(`${nome}-${tema}-${largura}.png`) });
}

for (const tema of ["claro", "escuro"] as const) {
  test.describe(`tema ${tema}`, () => {
    // Id do Discord e nome por tema: a sessão de um tema não pode vazar (banido, por exemplo) para o outro.
    const t = tema === "claro" ? "1" : "2";
    const u = (name: string) => `${name}-${RUN}${tema}${test.info().project.name === "mobile" ? "m" : "d"}`;
    test.beforeEach(async ({ page }) => {
      // `albion-hub:theme` é lido antes da primeira pintura: o tema vem fixado sem clique.
      await page.addInitScript((valor) => localStorage.setItem("albion-hub:theme", valor), tema === "claro" ? "light" : "dark");
      await largura(page);
    });

    test("bans:manage com members:view bane sem ver o mural nem a blacklist (TASK-052.02, itens 1 e 4)", async ({ page }) => {
      const alvoNome = u("cap-alvo");
      await quem(page, t + "41", alvoNome);
      const banidorId = await quem(page, t + "42", u("cap-banidor"));
      await quem(page, t + "40", u("cap-chefe"), ["admin"]);
      await darCapacidades(page, banidorId, ["bans:manage", "members:view"]);

      await quem(page, t + "42", u("cap-banidor"));
      await page.goto("/admin/membros");
      await expect(page.getByRole("heading", { name: "Membros", exact: true })).toBeVisible();
      await page.getByLabel("Buscar por nick ou usuário do Discord").fill(alvoNome);
      const linha = page.getByRole("row").filter({ hasText: `@${alvoNome}` });
      await expect(linha).toBeVisible();

      await rowAction(page, linha, "Banir");
      const dialogo = page.getByRole("dialog");
      await expect(dialogo.getByRole("heading", { name: /^Banir / })).toBeVisible();
      await expect(dialogo.getByLabel("Texto do mural (opcional)")).toHaveCount(0);
      await expect(dialogo.getByText("Só a staff vê: fica no histórico do membro.")).toBeVisible();
      await foto(page, "banir-sem-blacklist", tema);

      await dialogo.getByLabel("Motivo do banimento").fill("teste de permissão por pessoa");
      await dialogo.getByRole("button", { name: /^Banir / }).click();
      await expect(dialogo.getByText("Blacklist", { exact: true })).toHaveCount(0);
      await expect(dialogo.locator("#ban-blacklist-title")).toHaveCount(0);
      await foto(page, "banir-sem-blacklist-resultado", tema);
    });

    test("withdrawals:open sem settle não oferece \"Já paguei no jogo\" (TASK-052.02, item 5)", async ({ page }) => {
      const alvoNome = u("cap-alvo2");
      await quem(page, t + "43", alvoNome);
      const abridorId = await quem(page, t + "44", u("cap-abridor"));
      await quem(page, t + "40", u("cap-chefe"), ["admin"]);
      await darCapacidades(page, abridorId, ["withdrawals:open", "members:view"]);

      await quem(page, t + "44", u("cap-abridor"));
      await page.goto("/admin/membros");
      await page.getByLabel("Buscar por nick ou usuário do Discord").fill(alvoNome);
      const linha = page.getByRole("row").filter({ hasText: `@${alvoNome}` });
      await expect(linha).toBeVisible();
      await rowAction(page, linha, /Abrir saque/);
      const dialogo = page.getByRole("dialog");
      await expect(dialogo.getByText("Já paguei no jogo")).toHaveCount(0);
      await foto(page, "abrir-saque-sem-pago", tema);
    });

    test("com withdrawals:pay a mesma tela oferece \"Já paguei no jogo\" (TASK-052.02, item 5)", async ({ page }) => {
      const alvoNome = u("cap-alvo3");
      await quem(page, t + "45", alvoNome);
      const pagadorId = await quem(page, t + "46", u("cap-pagador"));
      await quem(page, t + "40", u("cap-chefe"), ["admin"]);
      await darCapacidades(page, pagadorId, ["withdrawals:open", "withdrawals:pay", "members:view"]);

      await quem(page, t + "46", u("cap-pagador"));
      await page.goto("/admin/membros");
      await page.getByLabel("Buscar por nick ou usuário do Discord").fill(alvoNome);
      const linha = page.getByRole("row").filter({ hasText: `@${alvoNome}` });
      await expect(linha).toBeVisible();
      await rowAction(page, linha, /Abrir saque/);
      const dialogo = page.getByRole("dialog");
      await expect(dialogo.getByText("Já paguei no jogo")).toBeVisible();
      await foto(page, "abrir-saque-com-pago", tema);
    });
  });
}
