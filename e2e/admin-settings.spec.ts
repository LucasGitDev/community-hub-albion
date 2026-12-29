import { expect, test, type Page } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/**
 * Configurações de funcionamento (TASK-122). Só computador: o bot está desligado no e2e, então o seletor
 * não tem nomes e a tela aceita o id digitado (AC: "o Discord não respondeu"). Membro sem admin não vê o item.
 * Os testes com lista usam `page.route` no endpoint de opções: é o catálogo do Discord, trocado por um fixo.
 */
test.skip(({ isMobile }) => isMobile, "Tela de admin é só de computador (regra do usuário, 2026-12-29).");
test.use({ viewport: { width: 1440, height: 900 } });

const CATALOG = {
  available: true,
  textChannels: [
    { id: "523456789012345601", name: "mural-blacklist" },
    { id: "423456789012345602", name: "avisos" },
    { id: "423456789012345603", name: "staff-nicks" },
  ],
  voiceChannels: [{ id: "623456789012345604", name: "Aguardando Evento" }],
  categories: [{ id: "723456789012345605", name: "Eventos" }],
  roles: [{ id: "323456789012345606", name: "Membro" }],
  emojis: [{ id: "1234567890123456607", name: "buffunfa" }],
};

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

/** Catálogo fixo no lugar do Discord: a lista aparece como no servidor real. */
async function stubCatalog(page: Page) {
  await page.route("**/api/admin/settings/options", (route) => route.fulfill({ json: CATALOG }));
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

test("só com teclado: abre a lista, filtra, escolhe com Enter, Tab leva ao Salvar e o foco volta ao campo", async ({ page }) => {
  await stubCatalog(page);
  await login(page, "78000000000000004", "cfg-teclado", ["admin"]);
  await page.goto("/admin/configuracoes");

  const row = page.getByRole("listitem").filter({ hasText: "Canal de espera" });
  const combo = row.getByRole("combobox", { name: "Canal de espera" });
  await expect(combo).toBeVisible();
  await combo.focus();
  await page.keyboard.press("ArrowDown");
  await expect(combo).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.type("aguard");
  await expect(page.getByRole("listbox", { name: "Canal de espera" }).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(combo).toHaveAttribute("aria-activedescendant", /-opt-0$/);
  await page.keyboard.press("Enter");
  await expect(combo).toHaveAttribute("aria-expanded", "false");
  await expect(combo).toHaveValue("Aguardando Evento");

  await page.keyboard.press("Tab");
  const save = row.getByRole("button", { name: "Salvar" });
  await expect(save).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Canal de espera salvo")).toBeVisible();
  await expect(combo).toBeFocused();
});

test("só com teclado: Escape fecha a lista sem apagar a escolha e Tab sem destaque não escolhe nada", async ({ page }) => {
  await stubCatalog(page);
  await login(page, "78000000000000005", "cfg-escape", ["admin"]);
  await page.goto("/admin/configuracoes");

  const row = page.getByRole("listitem").filter({ hasText: "Categoria dos eventos" });
  const combo = row.getByRole("combobox", { name: "Categoria dos eventos" });
  await combo.focus();
  await page.keyboard.press("ArrowDown");
  await expect(combo).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(combo).toHaveAttribute("aria-expanded", "false");
  await expect(combo).toHaveValue("");
  // Lista aberta sem nada destacado: Tab sai e não escolhe o primeiro item por engano.
  await combo.focus();
  await page.keyboard.type("Ev");
  await page.keyboard.press("Tab");
  await expect(combo).toHaveValue("");
});

test("apagar o texto no modo manual e salvar pede a mesma confirmação de Limpar", async ({ page }) => {
  await login(page, "78000000000000006", "cfg-manual", ["admin"]);
  await page.goto("/admin/configuracoes");

  const row = page.getByRole("listitem").filter({ hasText: "Canal de eventos" });
  const field = row.getByLabel("Canal de eventos");
  await expect(field).toHaveAttribute("placeholder", "ID: 17 a 20 números");
  await field.fill("523456789012345678");
  await row.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Canal de eventos salvo")).toBeVisible();

  await field.fill("");
  await row.getByRole("button", { name: "Salvar" }).click();
  const dialog = page.getByRole("dialog", { name: "Limpar Canal de eventos?" });
  await expect(dialog.getByText("A mensagem de inscrição dos eventos deixa de ser publicada.")).toBeVisible();
  await dialog.getByRole("button", { name: "Manter" }).click();
  await expect(row.getByText("Configurado")).toBeVisible();
  await expect(field).toHaveValue("");
});

test("tela no tema escuro, 1440", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("albion-hub:theme", "dark"));
  await stubCatalog(page);
  await login(page, "78000000000000007", "cfg-escuro", ["admin"]);
  await page.goto("/admin/configuracoes");
  await expect(page.getByRole("heading", { name: "Canais", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await snap(page, "admin-configuracoes-escuro");
});

test("seletor aberto com a lista do servidor, 1440", async ({ page }) => {
  await stubCatalog(page);
  await login(page, "78000000000000008", "cfg-seletor", ["admin"]);
  await page.goto("/admin/configuracoes");
  const combo = page.getByRole("combobox", { name: "Canal da timeline" });
  await combo.click();
  await expect(page.getByRole("option", { name: /mural-blacklist/ })).toBeVisible();
  await snap(page, "admin-configuracoes-seletor");
});
