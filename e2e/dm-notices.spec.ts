import { expect, test } from "@playwright/test";
import { login } from "./session";

/**
 * Avisos no privado em Meu perfil (TASK-109, decisão 4). O interruptor salva na hora, lembra depois de recarregar,
 * e se o servidor recusar volta ao que estava com a mensagem. As capturas saem em 1440 e 390. O app é só escuro
 * (index.html traz class="dark"), então não há captura clara.
 */
const SHOTS = "/private/tmp/claude-501/s/421502596490/scratchpad/109/shots";

test("membro desliga e liga os avisos, e a escolha sobrevive a recarregar (AC#2)", async ({ page }) => {
  await login(page, "301", "avisado", { gameNick: "Avisado" });
  await page.goto("/perfil");
  const toggle = page.getByRole("switch", { name: "Receber avisos no privado" });
  await expect(page.getByRole("region", { name: "Avisos no privado" })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Continua chegando mesmo desligado")).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(page.getByRole("switch", { name: "Receber avisos no privado" })).toHaveAttribute("aria-checked", "false");

  await page.getByRole("switch", { name: "Receber avisos no privado" }).click();
  await expect(page.getByRole("switch", { name: "Receber avisos no privado" })).toHaveAttribute("aria-checked", "true");
});

test("falha ao salvar volta a chave ao estado anterior e avisa na caixa (AC#2)", async ({ page }) => {
  await login(page, "302", "avisadotwo", { gameNick: "AvisadoDois" });
  await page.goto("/perfil");
  await expect(page.getByRole("switch", { name: "Receber avisos no privado" })).toHaveAttribute("aria-checked", "true");

  await page.route("**/api/me/notifications", (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    return route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada no teste." }) });
  });
  await page.getByRole("switch", { name: "Receber avisos no privado" }).click();
  const box = page.getByRole("region", { name: "Avisos no privado" });
  await expect(box.getByRole("alert")).toContainText("Falha simulada no teste.");
  await expect(page.getByRole("switch", { name: "Receber avisos no privado" })).toHaveAttribute("aria-checked", "true");
  await page.unrouteAll();
});

test("capturas da caixa em 1440 e 390", async ({ page }) => {
  await login(page, "303", "avisadothree", { gameNick: "AvisadoTres" });
  for (const [width, label] of [
    [1440, "desktop"],
    [390, "mobile"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/perfil");
    const box = page.getByRole("region", { name: "Avisos no privado" });
    await expect(box).toBeVisible();
    await box.scrollIntoViewIfNeeded();
    await box.screenshot({ path: `${SHOTS}/avisos-${label}.png` });
  }
});
