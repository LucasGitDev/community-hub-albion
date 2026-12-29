/**
 * Novidades (TASK-101): página com as versões do CHANGELOG, ponto de "versão nova" no menu e rodapé da
 * versão como link para a página. Desktop (1280) e celular (400) pelos projetos do Playwright.
 */
import { expect, test } from "@playwright/test";
import { login, snap } from "./session";

const PUBLISHED = { version: "1.0.0", commit: "6a7c7d3f0e1b2c3d4e5f60718293a4b5c6d7e8f9", builtAt: "2026-12-29T14:15:01.000Z" };

test.describe("novidades (TASK-101)", () => {
  test("primeira visita mostra o ponto; abrir a página apaga o ponto e lista as versões", async ({ page }, testInfo) => {
    await page.route("**/api/version", (route) => route.fulfill({ json: PUBLISHED }));
    await login(page, "1101", "novidades-a");
    await page.goto("/carteira");

    const dot = page.getByTestId("novidades-dot").filter({ visible: true });
    await expect(dot).toHaveCount(1);
    const link = page.getByRole("link", { name: /Novidades/ }).filter({ visible: true });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAccessibleName(/versão nova/);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

    await link.click();
    await expect(page).toHaveURL(/\/novidades$/);
    await expect(page.getByRole("heading", { level: 1, name: "Novidades" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "v1.0.0" })).toBeVisible();
    await expect(page.getByText("29 de dezembro de 2026")).toBeVisible();
    await expect(page.getByText("atual", { exact: true })).toBeVisible();
    await expect(page.getByText("Cada evento tem um código curto e único")).toBeVisible();
    // Gestão não aparece para o membro comum.
    await expect(page.getByRole("heading", { name: "Eventos e inscrição" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Gestão/ })).toHaveCount(0);
    // Não lançado nunca aparece para o membro.
    await expect(page.getByText("Não lançado")).toHaveCount(0);
    await expect(page.getByText("[Unreleased]")).toHaveCount(0);
    await snap(page, testInfo.project.name === "mobile" ? "novidades-celular" : "novidades-desktop");

    // Abrir a página apaga o ponto, inclusive depois de recarregar.
    await page.goto("/carteira");
    await expect(page.getByTestId("novidades-dot").filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Novidades/ }).filter({ visible: true })).not.toHaveAccessibleName(/versão nova/);
  });

  test("admin lê também o grupo de gestão", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "Staff ou acima: conferido só no computador.");
    await login(page, "1105", "novidades-admin", { roles: ["admin"] });
    await page.goto("/novidades");
    await expect(page.getByRole("heading", { name: "Gestão (staff e admin)" })).toBeVisible();
  });

  test("rodapé da versão leva à página de novidades", async ({ page }, testInfo) => {
    await page.route("**/api/version", (route) => route.fulfill({ json: PUBLISHED }));
    await login(page, "1102", "novidades-b");

    if (testInfo.project.name === "mobile") {
      await page.goto("/perfil");
      await page.getByTestId("app-version").filter({ visible: true }).click();
    } else {
      await page.goto("/carteira");
      await page.locator("aside").getByTestId("app-version").click();
    }
    await expect(page).toHaveURL(/\/novidades$/);
    await expect(page.getByRole("heading", { level: 1, name: "Novidades" })).toBeVisible();
  });

  test("localStorage bloqueado não quebra a página nem o menu", async ({ page }) => {
    await page.addInitScript(() => {
      const blocked = () => {
        throw new Error("localStorage bloqueado");
      };
      Object.defineProperty(window, "localStorage", { configurable: true, get: blocked });
    });
    await login(page, "1103", "novidades-c");
    await page.goto("/novidades");
    await expect(page.getByRole("heading", { level: 1, name: "Novidades" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "v1.0.0" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Novidades/ }).filter({ visible: true })).toHaveCount(1);
  });

  test("celular: item no menu inferior e página sem rolagem lateral", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "checagem só do celular");
    await login(page, "1104", "novidades-d");
    await page.goto("/novidades");
    await expect(page.getByRole("heading", { level: 1, name: "Novidades" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("link", { name: /Novidades/ }).filter({ visible: true })).toBeVisible();
  });
});
