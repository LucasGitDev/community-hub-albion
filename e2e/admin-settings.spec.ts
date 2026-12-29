import { expect, test, type Page } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/**
 * Configurações de funcionamento (TASK-122). Só computador: o bot está desligado no e2e, então o seletor
 * não tem nomes e a tela aceita o id digitado (AC: "o Discord não respondeu"). Membro sem admin não vê o item.
 */
test.skip(({ isMobile }) => isMobile, "Tela de admin é só de computador (regra do usuário, 2026-12-29).");
test.use({ viewport: { width: 1440, height: 900 } });

async function login(page: Page, base: string, username: string, roles: string[] = []) {
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(base), username, roles },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
  return username;
}

async function snap(page: Page, name: string) {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: "image/png" });
}

test("admin escolhe o canal da timeline, vê o estado mudar e o item aparece no menu Gestão", async ({ page }) => {
  await login(page, "78000000000000001", "cfg-admin", ["admin"]);
  await page.goto("/carteira");
  await page.getByRole("link", { name: "Configurações" }).click();

  await expect(page.getByRole("heading", { name: "Configurações", exact: true })).toBeVisible();
  const timeline = page.getByRole("listitem").filter({ hasText: "Canal da timeline" });
  await expect(timeline.getByText("Desligado")).toBeVisible();
  await expect(page.getByText("O Discord não respondeu agora")).toBeVisible();

  await timeline.getByLabel("Canal da timeline").fill("823456789012345678");
  await timeline.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Canal da timeline salvo")).toBeVisible();
  await expect(timeline.getByText("Configurado")).toBeVisible();
  await snap(page, "admin-configuracoes-salvo");
});

test("limpar uma configuração que faz falta pede confirmação com o que para", async ({ page }) => {
  await login(page, "78000000000000002", "cfg-admin2", ["admin"]);
  await page.goto("/admin/configuracoes");
  const row = page.getByRole("listitem").filter({ hasText: "Cargo Membro" });
  await expect(row.getByText("Precisa de atenção")).toBeVisible();
  await row.getByLabel("Cargo Membro").fill("323456789012345678");
  await row.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Cargo Membro salvo")).toBeVisible();

  await row.getByRole("button", { name: "Limpar" }).click();
  const dialog = page.getByRole("dialog", { name: "Limpar Cargo Membro?" });
  await expect(dialog.getByText("A aprovação de nick deixa de dar o cargo Membro.")).toBeVisible();
  await dialog.getByRole("button", { name: "Manter" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText("Configurado")).toBeVisible();
});

test("membro sem admin não vê o item e leva acesso negado na rota", async ({ page }) => {
  await login(page, "78000000000000003", "cfg-membro");
  await page.goto("/carteira");
  await expect(page.getByRole("link", { name: "Configurações" })).toHaveCount(0);
  await page.goto("/admin/configuracoes");
  await expect(page.getByRole("heading", { name: "Configurações", exact: true })).toHaveCount(0);
});
