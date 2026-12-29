import { expect, test, type Page } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/**
 * Smoke do painel (TASK-033, login real desde TASK-010). Cada teste anexa screenshot: evidência visual
 * pro agent/revisor em desktop e mobile (artifact no CI).
 */

/** Membros de demonstração: o Discord ID sai do helper, por arquivo e projeto. */
const PEOPLE = {
  ravenmoor: { roles: [] },
  thalya: { roles: ["caller"] },
  grimwald: { roles: ["staff"] },
  kestrel: { roles: [] },
  orin: { roles: [] },
  valdris: { roles: ["admin"] },
  brann: { roles: [] },
} as const;

/** Sessão real via dev-login (AUTH_DEV_LOGIN só em dev/e2e); cookie fica no contexto da página. */
async function loginAs(page: Page, name: keyof typeof PEOPLE) {
  const person = PEOPLE[name];
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(name), username: name, roles: person.roles },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
  await page.goto("/carteira");
  await expect(page.getByText("Disponível pra saque")).toBeVisible();
}

async function snap(page: Page, name: string) {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: "image/png" });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e-init")) {
      localStorage.clear();
      sessionStorage.setItem("e2e-init", "1");
    }
  });
});

/* Carteira, extrato e pedido de saque contra a API real: e2e/wallet.spec.ts (TASK-031). */

test("deslogado vê login com Discord em PT-BR e mensagem de erro do OAuth (TASK-010 AC#1)", async ({ page }) => {
  await page.goto("/carteira");
  await expect(page).toHaveURL(/\/entrar$/);
  const cta = page.getByRole("link", { name: "Entrar com Discord" });
  await expect(cta).toHaveAttribute("href", "/api/auth/discord");
  await page.goto("/entrar?erro=nao-membro");
  await expect(page.getByRole("alert")).toHaveText(/não é membro do servidor/);
  await snap(page, "login-erro-nao-membro");
});

test("navegação segue o papel: membro, caller e staff (TASK-010 AC#2)", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Principal" }).first();
  await loginAs(page, "ravenmoor");
  await expect(page.getByRole("link", { name: "Fila de saques" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Central de eventos" })).toHaveCount(0);

  await loginAs(page, "thalya");
  await expect(nav).toBeVisible();
  await expect(page.getByRole("link", { name: "Central de eventos" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Fila de saques" })).toHaveCount(0);

  await loginAs(page, "grimwald");
  await expect(page.getByRole("link", { name: "Fila de saques" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Acessos" })).toHaveCount(0);
});

test("rota sem permissão acessada direto mostra acesso negado (TASK-010 AC#3)", async ({ page }) => {
  await loginAs(page, "ravenmoor");
  await page.goto("/staff/saques");
  await expect(page).toHaveURL(/\/staff\/saques$/);
  await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
  await expect(page.getByText("Kestrel")).toHaveCount(0);
  await snap(page, "acesso-negado");
});

test("sair encerra a sessão", async ({ page }) => {
  await loginAs(page, "kestrel");
  await page.getByRole("button", { name: "Sair" }).locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto("/carteira");
  await expect(page).toHaveURL(/\/entrar$/);
});

test("refresh em rota client-side e /api servidos pelo Nest (TASK-004)", async ({ page, request }) => {
  await loginAs(page, "ravenmoor");
  await page.goto("/saques");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Meus saques" })).toBeVisible();
  await snap(page, "refresh-saques");

  const health = await request.get("/api/health");
  expect(health.headers()["content-type"]).toContain("application/json");
  const missing = await request.get("/api/nao-existe");
  expect(missing.status()).toBe(404);
  expect(missing.headers()["content-type"]).toContain("application/json");
});

test("admin concede e remove caller pelo painel (TASK-011 AC#1, TASK-052.03)", async ({ page }, testInfo) => {
  // Usuário próprio por projeto (desktop/mobile rodam em paralelo no mesmo banco).
  const who = testInfo.project.name === "mobile" ? "brann" : "orin";
  await loginAs(page, who);
  await loginAs(page, "valdris");
  await page.goto("/admin/acessos");
  await page.getByRole("link", { name: new RegExp(`@${who}`) }).click();
  // Caller é um conjunto pronto (PF3): aplicar marca as caixas, e nada é gravado antes de salvar.
  await page.getByRole("button", { name: "Aplicar Caller" }).click();
  await expect(page.getByRole("button", { name: "Salvar" })).toBeVisible();
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText(`Permissões de ${who} salvas`)).toBeVisible();
  // No celular a lista some com a pessoa aberta: o resumo confere no detalhe, que aparece nos dois tamanhos.
  await expect(page.getByText(`@${who} · Caller`)).toBeVisible();
  await snap(page, "admin-acessos");

  await loginAs(page, who);
  await expect(page.getByRole("link", { name: "Central de eventos" }).first()).toBeVisible();

  await loginAs(page, "valdris");
  await page.goto("/admin/acessos");
  await page.getByRole("link", { name: new RegExp(`@${who}`) }).click();
  await page.getByRole("button", { name: "Limpar" }).click();
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText(`Permissões de ${who} salvas`)).toBeVisible();
});

test("tema escuro é o padrão e a troca pra claro persiste no reload (TASK-036)", async ({ page }) => {
  await loginAs(page, "ravenmoor");
  const html = page.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("button", { name: "Usar tema claro" }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(page.getByText("Disponível pra saque")).toBeVisible();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await snap(page, "carteira-tema-claro");
  await page.getByRole("button", { name: "Usar tema escuro" }).click();
  await expect(html).toHaveClass(/\bdark\b/);
});
