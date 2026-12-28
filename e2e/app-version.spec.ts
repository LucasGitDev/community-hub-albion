/**
 * Versão no ar (TASK-100): o painel mostra `v<versão> · <commit curto>` para quem está logado.
 * Desktop: rodapé da barra lateral. Celular: fim de "Meu perfil". Sem dado ou com erro: nada.
 */
import { expect, test } from "@playwright/test";
import { login, snap } from "./session";

const PUBLISHED = { version: "0.1.0", commit: "6a7c7d3f0e1b2c3d4e5f60718293a4b5c6d7e8f9", builtAt: "2026-12-28T14:15:01.000Z" };

test.describe("versão no ar (TASK-100)", () => {
  test("sem APP_* no ambiente, a API responde nulls e o painel não mostra nada", async ({ page, request }, testInfo) => {
    const api = await request.get("/api/version");
    expect(api.status()).toBe(200);
    expect(await api.json()).toEqual({ version: null, commit: null, builtAt: null });

    await login(page, "0691", "versao-null");
    await page.goto(testInfo.project.name === "mobile" ? "/perfil" : "/carteira");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("app-version")).toHaveCount(0);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  });

  test("com versão publicada, mostra versão e commit curto no lugar certo de cada tamanho", async ({ page }, testInfo) => {
    await page.route("**/api/version", (route) => route.fulfill({ json: PUBLISHED }));
    await login(page, "0692", "versao-com");

    if (testInfo.project.name === "mobile") {
      await page.goto("/perfil");
      const label = page.getByTestId("app-version").filter({ visible: true });
      await expect(label).toHaveCount(1);
      await expect(label).toHaveText("v0.1.0 · 6a7c7d3");
      // Fim da página: abaixo do conteúdo principal do perfil.
      const box = await label.boundingBox();
      const headline = await page.getByRole("heading", { level: 1 }).boundingBox();
      expect(box!.y).toBeGreaterThan(headline!.y);
      await snap(page, "versao-celular-perfil");
    } else {
      await page.goto("/carteira");
      const label = page.getByTestId("app-version").filter({ visible: true });
      await expect(label).toHaveCount(1);
      await expect(label).toHaveText("v0.1.0 · 6a7c7d3");
      // Rodapé da barra lateral, não o cabeçalho.
      await expect(page.locator("aside").getByTestId("app-version")).toHaveText("v0.1.0 · 6a7c7d3");
      await snap(page, "versao-desktop-carteira");
    }
  });

  test("falha ao buscar a versão não mostra nada e não dispara toast", async ({ page }) => {
    await page.route("**/api/version", (route) => route.fulfill({ status: 500, body: "erro" }));
    await login(page, "0693", "versao-erro");
    await page.goto("/carteira");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("app-version")).toHaveCount(0);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  });
});
