import { expect, test, type Page, type Route } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/** Aprovação de nick pela staff (TASK-013, Q14/Q31). Discord IDs por projeto: desktop e mobile rodam em paralelo no mesmo banco. */

async function login(page: Page, base: string, username: string, roles: string[] = []) {
  const suffix = test.info().project.name === "mobile" ? "9" : "8";
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(base), username: `${username}${suffix}`, roles },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
  return `${username}${suffix}`;
}

async function snap(page: Page, name: string) {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/**
 * Membro aprovado que serve de indicador (TASK-123): quem ainda não é membro precisa dizer quem o indicou.
 * Chamar antes do login do membro, porque o login troca a sessão da página.
 */
async function seedReferrer(page: Page, index: string): Promise<string> {
  const nick = `Ind${discordId(index).slice(-8)}`;
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(index), username: `indica${index.slice(-3)}`, roles: [], gameNick: nick },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
  return nick;
}

async function requestNick(page: Page, nick: string, referrerNick: string) {
  await page.goto("/perfil");
  const change = page.getByRole("button", { name: "Pedir troca de nick" });
  const submit = page.getByRole("button", { name: /^(Enviar para aprovação|Pedir troca)$/ });
  // Reexecução no mesmo banco: membro já aprovado vê "Pedir troca de nick" em vez do formulário.
  await expect(change.or(page.getByLabel("Nick do personagem"))).toBeVisible();
  if (await change.isVisible()) await change.click();
  await page.getByLabel("Nick do personagem").fill(nick);
  // Quem ainda não é membro aprovado informa quem o indicou (TASK-123); o membro aprovado não vê o campo.
  const referrer = page.getByLabel("Quem te indicou");
  if (await referrer.isVisible()) await referrer.fill(referrerNick);
  await submit.click();
  await expect(page.getByText("Aguardando aprovação da staff")).toBeVisible();
}

test("staff aprova nick e membro vê o nick aprovado (AC#1, AC#2)", async ({ page }) => {
  const referrerNick = await seedReferrer(page, "71000000000000900");
  const member = await login(page, "71000000000000001", "aprovar");
  // nick único por execução: reexecutar no mesmo banco não colide com o nick já aprovado.
  const nick = `Ok${Date.now().toString(36)}${member.slice(-1)}`;
  await requestNick(page, nick, referrerNick);
  // A fila da staff é só de computador (regra de 2026-12-29): o celular para aqui, depois do pedido do membro.
  test.skip(test.info().project.name === "mobile", "Fila da staff é conferida só no computador (1440)");

  await login(page, "71000000000000101", "staffa", ["staff"]);
  await page.goto("/staff/membros");
  await expect(page.getByRole("heading", { name: "Aprovação de nick" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: `@${member}` });
  await expect(row.getByText(nick, { exact: true })).toBeVisible();
  // ALBION_REGION ausente (default do e2e): consulta desligada não mostra status nem impede aprovar (TASK-016 AC#2).
  await expect(row.getByText(/no Albion|API do Albion/)).toHaveCount(0);
  await snap(page, "staff-membros-fila");
  await row.getByRole("button", { name: "Aprovar nick" }).click();
  await expect(page.getByText("Nick aprovado")).toBeVisible();
  await expect(row).toHaveCount(0);

  await login(page, "71000000000000001", "aprovar");
  await page.goto("/perfil");
  await expect(page.getByText("Nick aprovado")).toBeVisible();
  await expect(page.getByText(nick, { exact: true })).toBeVisible();
  await expect(page.getByText("Aguardando aprovação da staff")).toHaveCount(0);
});

test("staff recusa com motivo e membro vê o motivo (AC#1, AC#2)", async ({ page }) => {
  const referrerNick = await seedReferrer(page, "71000000000000902");
  const member = await login(page, "71000000000000002", "recusar");
  const nick = `No${Date.now().toString(36)}${member.slice(-1)}`;
  await requestNick(page, nick, referrerNick);
  // A fila da staff é só de computador (regra de 2026-12-29): o celular para aqui, depois do pedido do membro.
  test.skip(test.info().project.name === "mobile", "Fila da staff é conferida só no computador (1440)");

  await login(page, "71000000000000102", "staffr", ["staff"]);
  await page.goto("/staff/membros");
  const row = page.getByRole("listitem").filter({ hasText: `@${member}` });
  await row.getByRole("button", { name: "Recusar" }).click();
  await expect(row.getByRole("button", { name: "Confirmar recusa" })).toBeDisabled();
  await row.getByLabel("Motivo da recusa (o membro vê essa mensagem)").fill("Não achei esse personagem no jogo.");
  await snap(page, "staff-membros-recusa");
  await row.getByRole("button", { name: "Confirmar recusa" }).click();
  await expect(page.getByText("Nick recusado")).toBeVisible();
  await expect(row).toHaveCount(0);

  await login(page, "71000000000000002", "recusar");
  await page.goto("/perfil");
  await expect(page.getByText(`A staff recusou o nick ${nick}`)).toBeVisible();
  await expect(page.getByText("Não achei esse personagem no jogo.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Enviar para aprovação" })).toBeVisible();
  await snap(page, "nick-recusado");
});

test("membro sem permissão não abre a fila nem a API (AC#3)", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "Fila da staff é conferida só no computador (1440)");
  await login(page, "71000000000000003", "curioso");
  await page.goto("/staff/membros");
  await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
  expect((await page.request.get("/api/staff/nick-requests")).status()).toBe(403);
});

/**
 * Não aplicado no Discord (TASK-106). O bot fica desligado no e2e: a falha real nunca acontece, então a lista e a
 * nova tentativa são interceptadas no formato real da API. O 503 sem bot é o único desfecho que não é trocado.
 */
const PESSOA_ID = "0a6b1c2d-0000-4000-8000-0000000000a1";
const MSG_PERMISSAO = "O Discord recusou: o bot não tem permissão, ou o cargo dele está abaixo do cargo Membro ou do membro. Confira Gerenciar Apelidos e Gerenciar Cargos.";
const MSG_TEMPO = "O Discord demorou para responder. Tente de novo.";

interface PendenciaFalsa {
  userId: string;
  displayName: string | null;
  discordUsername: string;
  gameNick: string | null;
  items: { action: "nickname" | "member_role"; reason: string; reasonMessage: string; attempts: number; lastAttemptAt: string }[];
}

const agora = () => new Date(Date.now() - 2 * 3_600_000).toISOString();
const pendencia = (over: Partial<PendenciaFalsa> = {}): PendenciaFalsa => ({
  userId: PESSOA_ID,
  displayName: "Ana Teste",
  discordUsername: "ana.teste",
  gameNick: "AnaVelha",
  items: [{ action: "nickname", reason: "bot_permission", reasonMessage: MSG_PERMISSAO, attempts: 1, lastAttemptAt: agora() }],
  ...over,
});

/** Intercepta a lista (GET) e a nova tentativa (POST). `lista` = null deixa a rota real (bot desligado, sem pendência). */
async function interceptarNaoAplicado(page: Page, lista: { status: number; people?: PendenciaFalsa[] } | null, tentativa?: { status: number; body: unknown; delayMs?: number; onCall?: () => void }) {
  if (lista) {
    await page.route(
      (url) => url.pathname === "/api/staff/nick-sync-failures",
      async (route: Route) => {
        if (lista.status !== 200) return route.fulfill({ status: lista.status, contentType: "application/json", body: JSON.stringify({ message: "Falha ao carregar." }) });
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ people: lista.people ?? [] }) });
      },
    );
  }
  if (tentativa) {
    await page.route(
      (url) => /\/api\/staff\/nick-sync-failures\/[^/]+\/retry$/.test(url.pathname),
      async (route: Route) => {
        tentativa.onCall?.();
        if (tentativa.delayMs) await new Promise((resolve) => setTimeout(resolve, tentativa.delayMs));
        await route.fulfill({ status: tentativa.status, contentType: "application/json", body: JSON.stringify(tentativa.body) });
      },
    );
  }
}

test.describe("não aplicado no Discord (TASK-106)", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("pendência aparece acima dos pedidos, com o que faltou, o motivo, as tentativas e Tentar de novo", async ({ page }) => {
    await login(page, "71000000000000201", "naoaplicou", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia({ items: [
      { action: "nickname", reason: "bot_permission", reasonMessage: MSG_PERMISSAO, attempts: 2, lastAttemptAt: agora() },
      { action: "member_role", reason: "timeout", reasonMessage: MSG_TEMPO, attempts: 1, lastAttemptAt: agora() },
    ] })] });
    await page.goto("/staff/membros");
    const secao = page.getByRole("region", { name: "Não aplicado no Discord" });
    await expect(secao.getByText("Ana Teste")).toBeVisible();
    await expect(secao.getByText("Apelido vigente: AnaVelha")).toBeVisible();
    await expect(secao.getByText(MSG_PERMISSAO)).toBeVisible();
    await expect(secao.getByText("2 tentativas")).toBeVisible();
    const botao = secao.getByRole("button", { name: "Tentar de novo" });
    await expect(botao).toBeVisible();
    // A seção fica acima da fila de pedidos.
    const topoSecao = (await secao.boundingBox())!.y;
    const topoFila = (await page.getByRole("heading", { name: "Pedidos para conferir" }).boundingBox())!.y;
    expect(topoSecao).toBeLessThan(topoFila);
    if (test.info().project.name === "mobile") expect((await botao.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await snap(page, "nao-aplicado-com-pendencia");
  });

  test("tentar de novo que deu certo tira a pessoa da lista com aviso e leva o foco ao cabeçalho da fila", async ({ page }) => {
    await login(page, "71000000000000202", "naoaplicou2", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia()] }, { status: 200, body: { person: null, results: [{ action: "member_role", outcome: "applied" }] } });
    await page.goto("/staff/membros");
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    await expect(page.getByText("Aplicado no Discord", { exact: true })).toBeVisible();
    // Toast e anúncio não repetem a mesma frase: o sucesso é dito só pelo toast.
    await expect(page.locator("[data-nick-sync-live]")).toHaveText("");
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toHaveCount(0);
    const cabecalho = page.getByRole("heading", { name: "Pedidos para conferir" });
    await expect(cabecalho).toBeFocused();
    await expect(cabecalho).toHaveClass(/focus-visible:ring-2/);
  });

  test("tentar de novo que falha de novo atualiza o motivo e anuncia ao leitor de tela", async ({ page }) => {
    await login(page, "71000000000000203", "naoaplicou3", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia()] }, { status: 200, body: { person: pendencia({ items: [{ action: "nickname", reason: "timeout", reasonMessage: MSG_TEMPO, attempts: 2, lastAttemptAt: agora() }] }), results: [{ action: "nickname", outcome: "timeout" }] } });
    await page.goto("/staff/membros");
    const botao = page.getByRole("button", { name: "Tentar de novo" });
    await botao.click();
    const secao = page.getByRole("region", { name: "Não aplicado no Discord" });
    await expect(secao.getByRole("listitem").getByText(MSG_TEMPO, { exact: true })).toBeVisible();
    await expect(secao.getByText("2 tentativas")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Ainda não aplicado para Ana Teste" })).toHaveCount(1);
    // O resultado da última tentativa fica sob o botão, e o botão o lê por aria-describedby.
    const frase = "Apelido não aplicado. O Discord demorou para responder. Tente de novo.";
    await expect(secao.getByText(frase, { exact: true })).toBeVisible();
    const ids = (await botao.getAttribute("aria-describedby"))?.split(" ") ?? [];
    const textos = await page.evaluate((lista) => lista.map((id) => document.getElementById(id)?.textContent ?? ""), ids);
    expect(textos.join(" ")).toContain(frase);
    // O foco continua no botão que foi usado, mesmo depois da resposta.
    await expect(secao.getByRole("button", { name: "Tentar de novo" })).toBeFocused();
    await snap(page, "nao-aplicado-falhou-de-novo");
  });

  test("tentando: botão ocupado e um envio só, mesmo com clique duplo", async ({ page }) => {
    await login(page, "71000000000000204", "naoaplicou4", ["staff"]);
    let chamadas = 0;
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia()] }, { status: 200, body: { person: null, results: [{ action: "nickname", outcome: "applied" }] }, delayMs: 2000, onCall: () => chamadas++ });
    await page.goto("/staff/membros");
    const botao = page.getByRole("button", { name: "Tentar de novo" });
    // Lê a cor só depois de a transição do botão acabar: no meio dela o valor muda a cada quadro.
    const fundo = (alvo: ReturnType<typeof page.getByRole>) =>
      alvo.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(el).backgroundColor;
      });
    await botao.dblclick();
    // Ocupado sem perder o foco: aria-disabled mantém o botão focável e o envio único vem da guarda.
    await expect(page.getByRole("button", { name: "Tentando…" })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Tentando…" })).toBeFocused();
    // Ocupado não reage ao mouse: o fundo com o ponteiro em cima é igual ao fundo sem ele.
    const ocupado = page.getByRole("button", { name: "Tentando…" });
    await page.mouse.move(0, 0);
    const semMouse = await fundo(ocupado);
    await ocupado.hover();
    expect(await fundo(ocupado)).toBe(semMouse);
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toHaveCount(0);
    expect(chamadas).toBe(1);
  });

  test("ajuste 3: banido que entra no meio não vira 'Aplicado no Discord' nem na tela nem no aviso", async ({ page }) => {
    await login(page, "71000000000000209", "naoaplicou9", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia({ items: [{ action: "member_role", reason: "other", reasonMessage: MSG_TEMPO, attempts: 1, lastAttemptAt: agora() }] })] }, { status: 200, body: { person: null, results: [{ action: "member_role", outcome: "banned" }] } });
    await page.goto("/staff/membros");
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    // Banido é dito uma vez, pelo toast. A região fica vazia para não repetir.
    await expect(page.getByText("Cargo Membro não dado porque a conta está banida.")).toHaveCount(1);
    await expect(page.locator("[data-nick-sync-live]")).toHaveText("");
    await expect(page.getByText("Aplicado no Discord", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toHaveCount(0);
  });

  test("ajuste 4: o anúncio é o mesmo elemento antes e depois de a última pendência sair", async ({ page }) => {
    await login(page, "71000000000000210", "naoaplicou10", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia()] }, { status: 200, body: { person: null, results: [{ action: "nickname", outcome: "applied" }] } });
    await page.goto("/staff/membros");
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __anuncio: Element | null }).__anuncio = document.querySelector("[data-nick-sync-live]");
    });
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toHaveCount(0);
    const mesmo = await page.evaluate(() => {
      const antes = (window as unknown as { __anuncio: Element | null }).__anuncio;
      return antes !== null && antes.isConnected && antes === document.querySelector("[data-nick-sync-live]");
    });
    expect(mesmo).toBe(true);
    await expect(page.locator("[data-nick-sync-live]")).toHaveText("");
  });

  test("falha de rede ao carregar vira alerta em português, com Tentar de novo, sem derrubar a fila", async ({ page }) => {
    await login(page, "71000000000000205", "naoaplicou5", ["staff"]);
    await page.route((url) => url.pathname === "/api/staff/nick-sync-failures", (route) => route.abort("failed"));
    await page.goto("/staff/membros");
    const alerta = page.getByRole("alert");
    await expect(alerta.getByRole("heading", { name: "Não deu para carregar o que falta no Discord" })).toHaveClass(/text-lg/);
    await expect(alerta.getByText("Não foi possível carregar as pendências. Verifique a conexão e tente de novo.")).toBeVisible();
    await expect(page.getByText(/Failed to fetch|NetworkError|Load failed/)).toHaveCount(0);
    await expect(alerta.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pedidos para conferir" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Aprovação de nick" })).toBeVisible();
  });

  test("sem pendência a seção não aparece", async ({ page }) => {
    await login(page, "71000000000000206", "naoaplicou6", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [] });
    await page.goto("/staff/membros");
    await expect(page.getByRole("heading", { name: "Pedidos para conferir" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toHaveCount(0);
  });

  test("bot desligado: a tentativa mostra a frase da API e a lista continua aberta", async ({ page }) => {
    await login(page, "71000000000000207", "naoaplicou7", ["staff"]);
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia()] });
    await page.route(
      (url) => /\/api\/staff\/nick-sync-failures\/[^/]+\/retry$/.test(url.pathname),
      (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "O bot está desligado: não dá para aplicar no Discord agora. Ligue o bot e tente de novo." }) }),
    );
    await page.goto("/staff/membros");
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" }).getByRole("listitem").getByText("O bot está desligado: não dá para aplicar no Discord agora.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Não aplicado no Discord" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pedidos para conferir" })).toBeVisible();
  });

  test("nome longo quebra sem empurrar os botões para fora da tela", async ({ page }) => {
    await login(page, "71000000000000208", "naoaplicou8", ["staff"]);
    const longo = "Maria Fernanda da Silva Oliveira Santos Pereira de Almeida Costa Souza Lima Rocha Ferreira";
    await interceptarNaoAplicado(page, { status: 200, people: [pendencia({ displayName: longo, discordUsername: "usuario.com.nome.muito.grande.para.caber.na.linha" })] });
    await page.goto("/staff/membros");
    const botao = page.getByRole("button", { name: "Tentar de novo" });
    await expect(botao).toBeVisible();
    const largura = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(largura).toBe(true);
    await snap(page, "nao-aplicado-nome-longo");
  });
});
