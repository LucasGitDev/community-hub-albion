import { expect, test, type Page } from "@playwright/test";
import { discordId, ORIGIN } from "./session";

/**
 * Página própria do evento (TASK-110). Tela de membro: roda em desktop e celular. Setup por API (mais rápido
 * que a Central); o que se prova aqui é o caminho que a pessoa faz: lista → página → entrar → sair.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");

async function login(page: Page, base: string, username: string, roles: string[] = []) {
  const suffix = tag() === "M" ? "9" : "8";
  const res = await page.request.post("/api/auth/dev-login", {
    data: { discordId: discordId(base), username: `${username}${suffix}`, roles },
    headers: { Origin: ORIGIN },
  });
  expect(res.status()).toBe(204);
}

/** Screenshot da tela inteira no tamanho pedido, anexada ao relatório e copiada para a pasta de revisão. */
async function snap(page: Page, name: string, width: 1440 | 390) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const path = test.info().outputPath(`${name}-${width}.png`);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
  await test.info().attach(`${name}-${width}`, { path, contentType: "image/png" });
}

/** Staff monta o template e o caller abre um evento com uma vaga de Tank e outra de Healer. */
async function openEvent(page: Page, run: string): Promise<{ id: string; name: string }> {
  await login(page, "76000000000000001", "staffP", ["staff"]);
  const roles = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  const template = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: {
      name: `Página ${run}`,
      description: null,
      minPartySize: 1,
      maxPartySize: null,
      active: true,
      roles: [
        { roleId: roles.roles.find((r) => r.name === "Tank")!.id, slots: 1, buffunfaMin: 0, buffunfaMax: 0 },
        { roleId: roles.roles.find((r) => r.name === "Healer")!.id, slots: 2, buffunfaMin: 0, buffunfaMax: 0 },
      ],
    },
  });
  expect(template.status()).toBe(201);
  const templateId = ((await template.json()) as { id: string }).id;

  await login(page, "76000000000000002", "callerP", ["caller"]);
  const name = `Evento ${run}`;
  const created = await page.request.post("/api/events", { headers: { Origin: ORIGIN }, data: { templateId, name } });
  expect(created.status()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;
  const opened = await page.request.post(`/api/events/${id}/transitions/open`, { headers: { Origin: ORIGIN } });
  expect(opened.status()).toBe(200);
  return { id, name };
}

test("AC#1 e AC#2: a lista leva à página; a página entra numa role, sai e copia o link", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}${Date.now().toString(36)}`;
  const { id, name } = await openEvent(page, run);

  await login(page, "76000000000000003", "membroP");
  await page.goto("/eventos");
  // AC#1: o nome na lista é um link para o endereço do evento.
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${id}$`));
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  // Entrar pela página: a tela de situação e a role mudam sem recarregar a página inteira.
  await page.getByRole("button", { name: "Entrar em Tank" }).click();
  await expect(page.getByText("Vaga garantida em Tank")).toBeVisible();
  await expect(page.getByRole("region", { name: "Minha situação" }).getByText("Tank, confirmado")).toBeVisible();

  // Revisão visual com a inscrição feita: claro e escuro (tema vem do localStorage), 1440 e 390.
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("albion-hub:theme", t), theme);
    await page.reload();
    await snap(page, `evento-pagina-${theme}`, 1440);
    await snap(page, `evento-pagina-${theme}`, 390);
  }

  // Sair pela página, com o mesmo texto da lista.
  await page.getByRole("button", { name: "Sair do evento" }).click();
  await expect(page.getByText("Você saiu do evento")).toBeVisible();
  await expect(page.getByText("Você ainda não entrou.")).toBeVisible();

  // Copiar link: a cópia reusa o utilitário da inscrição; o toast confirma (ou diz como copiar).
  await page.getByRole("button", { name: "Copiar link" }).click();
  await expect(page.getByText(/Link copiado|Não consegui copiar o link/)).toBeVisible();

});

test("AC#4: id inválido e id inexistente mostram a mesma mensagem, sem dizer qual dos dois", async ({ page }) => {
  test.setTimeout(60_000);
  await login(page, "76000000000000004", "membroQ");
  for (const path of ["/eventos/nao-e-uuid", "/eventos/00000000-0000-4000-8000-000000000000"]) {
    await page.goto(path);
    await expect(page.getByText("Evento não encontrado ou sem acesso.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Ver os eventos" })).toBeVisible();
  }
});

test("evento cancelado: a página mostra o aviso e nenhum botão de entrar", async ({ page }) => {
  test.setTimeout(120_000);
  const run = `${tag()}${Date.now().toString(36)}c`;
  const { id } = await openEvent(page, run);
  await login(page, "76000000000000002", "callerP", ["caller"]);
  const cancelled = await page.request.post(`/api/events/${id}/transitions/cancel`, { headers: { Origin: ORIGIN }, data: { reason: "sem gente" } });
  expect(cancelled.status()).toBe(200);

  await login(page, "76000000000000005", "membroC");
  await page.goto(`/eventos/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Entrar/ })).toHaveCount(0);
  await expect(page.getByText(/cancelad/i).first()).toBeVisible();
});

test("estados da página no escuro: cancelado, finalizado, espera, lotado, carregando, erro e não encontrado", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}${Date.now().toString(36)}s`;
  const { id } = await openEvent(page, run);
  await login(page, "76000000000000006", "membroS");
  const me = (await (await page.request.get("/api/auth/me")).json()) as { user: { id: string } };
  const real = (await (await page.request.get(`/api/events/${id}/page`)).json()) as {
    event: { roles: { id: string; name: string; slots: number }[] };
    occupancy: { eventId: string; slotId: string; confirmed: number; waitlist: number }[];
    mySignups: unknown[];
    signups: unknown[];
    members: { userId: string; nick: string; gameNick: string | null }[];
  };
  const tank = real.event.roles.find((r) => r.name === "Tank")!;
  const now = new Date().toISOString();
  const signup = (userId: string, status: "confirmed" | "waitlist", position: number) => ({
    id: `s-${userId}-${status}`,
    eventId: id,
    userId,
    slotId: tank.id,
    roleName: "Tank",
    status,
    position,
    decidedByUserId: null,
    createdAt: now,
    updatedAt: now,
  });
  const occupancy = (confirmed: number, waitlist: number) => [{ eventId: id, slotId: tank.id, confirmed, waitlist }];
  const page200 = (over: Record<string, unknown>) => ({ ...real, ...over });

  // Cada estado troca a resposta de uma mesma rota. `ok` devolve JSON; `hang` nunca responde (carregando).
  let answer: (route: import("@playwright/test").Route) => Promise<void> = (route) => route.fulfill({ json: real });
  await page.route(`**/api/events/${id}/page`, (route) => answer(route));
  // localStorage só existe na origem da página: abre uma tela pública antes de gravar o tema.
  await page.goto("/entrar");
  await page.evaluate(() => localStorage.setItem("albion-hub:theme", "dark"));

  const states: { name: string; setup: () => void }[] = [
    {
      name: "cancelado",
      setup: () => {
        answer = (route) => route.fulfill({ json: page200({ event: { ...real.event, status: "cancelled", cancelReason: "sem gente" }, occupancy: occupancy(0, 0), mySignups: [] }) });
      },
    },
    {
      name: "finalizado",
      setup: () => {
        answer = (route) => route.fulfill({ json: page200({ event: { ...real.event, status: "finished" }, occupancy: occupancy(1, 0), signups: [signup("outro", "confirmed", 0)], members: [...real.members, { userId: "outro", nick: "Tanque Antigo", gameNick: null }] }) });
      },
    },
    {
      name: "espera",
      setup: () => {
        answer = (route) =>
          route.fulfill({
            json: page200({
              occupancy: occupancy(1, 1),
              mySignups: [signup(me.user.id, "waitlist", 2)],
              signups: [signup("outro", "confirmed", 0), signup(me.user.id, "waitlist", 2)],
              members: [...real.members, { userId: "outro", nick: "Tanque Antigo", gameNick: null }],
            }),
          });
      },
    },
    {
      name: "lotado",
      setup: () => {
        answer = (route) => route.fulfill({ json: page200({ occupancy: occupancy(1, 0), mySignups: [], signups: [signup("outro", "confirmed", 0)], members: [...real.members, { userId: "outro", nick: "Tanque Antigo", gameNick: null }] }) });
      },
    },
    {
      name: "carregando",
      setup: () => {
        answer = () => new Promise<void>(() => undefined);
      },
    },
    {
      name: "erro",
      setup: () => {
        answer = (route) => route.fulfill({ status: 500, json: { message: "Falha no servidor. Tente de novo." } });
      },
    },
    {
      name: "nao-encontrado",
      setup: () => {
        answer = (route) => route.fulfill({ status: 404, json: { statusCode: 404, message: "Evento não encontrado ou sem acesso.", error: "Not Found" } });
      },
    },
  ];

  for (const state of states) {
    state.setup();
    await page.goto(`/eventos/${id}`);
    if (state.name === "carregando") {
      await expect(page.getByText("Carregando evento…")).toBeAttached();
    } else if (state.name === "erro") {
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
    } else if (state.name === "nao-encontrado") {
      await expect(page.getByText("Evento não encontrado ou sem acesso.")).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    await snap(page, `estado-${state.name}-dark`, 1440);
    await snap(page, `estado-${state.name}-dark`, 390);
  }
});
