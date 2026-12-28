import { expect, test, type Page } from "@playwright/test";
import { discordId, login, ORIGIN, snap } from "./session";

/**
 * Lista de inscritos com o evento em andamento (TASK-093, parte 2), ponta a ponta.
 *
 * O setup vai por API (template, evento, inscrições, saldo semeado) para cada teste mexer só no que
 * quer provar; as asserções são na tela. Cada usuário tem o sufixo do projeto (desktop ou celular), para
 * os dois rodarem em paralelo contra o mesmo banco sem colidir nick nem nome de evento.
 *
 * Índices de login: `<teste><n>`, com n 0 = staff, 1 = dono (caller), 2 em diante = membros da rodada.
 */

const tag = () => (test.info().project.name === "mobile" ? "M" : "D");
const isMobile = () => test.info().project.name === "mobile";

/** Índice de login de um usuário do teste: dígitos, e único dentro do teste. */
const idx = (testNo: number, n: number): string => `${testNo}${n}`;
/**
 * Identificador desta execução. O banco de e2e guarda usuários de rodadas anteriores, então um nick só
 * com o nome e o projeto colide com eles na busca de quem adicionar.
 */
const RUN = Date.now().toString(36);
/** Nome de exibição: leva o projeto (desktop ou celular) e a rodada, então não colide com nada no banco. */
const nick = (name: string): string => `${name}${tag()}${RUN}`;

const STAFF = 0;
const OWNER = 1;

interface Member {
  n: number;
  name: string;
  /** Saldo semeado no login, em Buffunfa. Ausente = sem saldo. */
  ledger?: string;
  /** Nome da role no template (Tank, Healer, ou uma criada pelo teste). */
  slot: string;
}

interface SetupOptions {
  /** Taxa de entrada em Buffunfa. Default 30. */
  fee?: string;
  /** Roles do template. Default Tank (1 vaga) e Healer (2). Nomes fora do catálogo são criados. */
  roles?: string[];
}

/** Vagas por role quando o teste não diz: Tank 1, Healer 2, o resto 1. */
const SLOTS: Record<string, number> = { Tank: 1, Healer: 2 };

/**
 * Põe o canal de voz no evento e abre a sessão de voz de quem está na call agora (seam de dev, TASK-093).
 * Sem isso, o caller não acha ninguém: só a staff adiciona quem não está na call.
 */
async function inCall(page: Page, eventId: string, testNo: number, discordIds: string[]): Promise<void> {
  const channelId = discordId(`9${testNo}`);
  const res = await page.request.post("/api/auth/dev-call", { headers: { Origin: ORIGIN }, data: { eventId, channelId, discordIds } });
  expect(res.status()).toBe(204);
}

interface Setup {
  eventId: string;
  eventName: string;
}

/**
 * Template com Tank (1 vaga) e Healer (2), evento com taxa de 30 BUF, inscrições fechadas e evento
 * iniciado. Quem entrou na espera de Tank pagou 30 e recebe de volta no início (F6-42).
 */
async function startedEvent(page: Page, testNo: number, run: string, members: Member[], options: SetupOptions = {}): Promise<Setup> {
  await login(page, idx(testNo, STAFF), nick("staff"), { roles: ["staff"] });
  const wanted = options.roles ?? ["Tank", "Healer"];
  let { roles } = (await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] };
  // O catálogo nasce com seis roles; as que o teste pede e não existem são criadas por nome único.
  for (const name of wanted) {
    if (roles.some((r) => r.name === name)) continue;
    const created = await page.request.post("/api/event-roles", { headers: { Origin: ORIGIN }, data: { name, description: null } });
    expect(created.status()).toBe(201);
  }
  roles = ((await (await page.request.get("/api/event-roles")).json()) as { roles: { id: string; name: string }[] }).roles;
  const templateRes = await page.request.post("/api/event-templates", {
    headers: { Origin: ORIGIN },
    data: {
      name: `Disputado ${run}`,
      description: null,
      minPartySize: 2,
      // O máximo tem que cobrir as vagas somadas (o template recusa o contrário).
      maxPartySize: Math.max(3, wanted.reduce((total, name) => total + (SLOTS[name] ?? 1), 0)),
      active: true,
      roles: wanted.map((name) => ({ roleId: roles.find((r) => r.name === name)!.id, slots: SLOTS[name] ?? 1, buffunfaMin: "0", buffunfaMax: "0" })),
    },
  });
  expect(templateRes.status()).toBe(201);
  const template = (await templateRes.json()) as { id: string };

  await login(page, idx(testNo, OWNER), nick("owner"), { roles: ["caller"] });
  const eventName = `Evento ${run}`;
  const created = await page.request.post("/api/events", {
    headers: { Origin: ORIGIN },
    data: { templateId: template.id, name: eventName, description: null, startsAt: null, signupsCloseAt: null },
  });
  expect(created.status()).toBe(201);
  const event = (await created.json()) as { id: string; roles: { id: string; name: string }[] };

  const fee = await page.request.patch(`/api/events/${event.id}/entry-fee`, { headers: { Origin: ORIGIN }, data: { entryFee: options.fee ?? "30" } });
  expect(fee.status()).toBe(200);
  await transition(page, event.id, "open");

  // Entrada cobra no ato, inclusive da espera: quem não tem saldo nem entra, então o saldo vai no login.
  for (const m of members) {
    await login(page, idx(testNo, m.n), nick(m.name), {
      ledger: m.ledger ? [{ amount: m.ledger, currency: "buffunfa", kind: "split_payout", memo: "presença" }] : [],
    });
    const slotId = event.roles.find((r) => r.name === m.slot)!.id;
    const joined = await page.request.post(`/api/events/${event.id}/signups`, { headers: { Origin: ORIGIN }, data: { slotId } });
    expect(joined.status()).toBe(200);
  }

  await login(page, idx(testNo, OWNER), nick("owner"), { roles: ["caller"] });
  await transition(page, event.id, "close");
  await transition(page, event.id, "start");
  return { eventId: event.id, eventName };
}

async function transition(page: Page, eventId: string, action: string): Promise<void> {
  const res = await page.request.post(`/api/events/${eventId}/transitions/${action}`, { headers: { Origin: ORIGIN }, data: {} });
  expect(res.status(), `transição ${action}`).toBe(200);
}

/** Abre a central de eventos e seleciona o evento; devolve a região de detalhe dele. */
async function openEvent(page: Page, eventName: string) {
  await page.goto("/staff/eventos");
  await page.getByRole("region", { name: "Eventos", exact: true }).getByRole("button", { name: new RegExp(eventName) }).click();
  return page.getByRole("region", { name: eventName });
}

/** Saldo que o chip do cabeçalho mostra para quem está logado agora. */
async function expectBalance(page: Page, expected: string): Promise<void> {
  await page.goto("/eventos");
  await expect(page.getByRole("link", { name: "Meus saldos" })).toContainText(expected);
}

test("troca de role de confirmado sem cobrar taxa de novo (TASK-093, item 1)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}1${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 1, run, [{ n: 2, name: "tankA", ledger: "100", slot: "Tank" }]);
  await login(page, idx(1, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  const tankSection = detail.getByRole("region", { name: "Role Tank" });
  await expect(tankSection.getByText(nick("tankA"))).toBeVisible();
  // Em andamento não existe "↓ espera": a tela oferece só o que faz sentido agora.
  await expect(detail.getByRole("button", { name: "↓ espera" })).toHaveCount(0);

  const trigger = detail.getByRole("button", { name: `Ações de ${nick("tankA")}` });
  if (isMobile()) {
    // Alvo de toque: o gatilho do menu tem 44px no celular (regra do painel para toque).
    const box = await trigger.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  await trigger.click();
  await page.getByRole("menuitem", { name: "Healer" }).click();
  await expect(page.getByText(`${nick("tankA")} foi para Healer`)).toBeVisible();
  // Sem taxa e sem a frase de presença: a troca não cobra e não recomeça a presença.
  await expect(page.getByText("A presença conta a partir de agora")).toHaveCount(0);
  const healerSection = detail.getByRole("region", { name: "Role Healer" });
  await expect(healerSection.getByText(nick("tankA"))).toBeVisible();
  await expect(tankSection.getByText("Vaga livre.")).toBeVisible();
  // A linha saiu da seção de origem: o foco vai para a seção de destino.
  await expect(healerSection).toBeFocused();
  await snap(page, `troca-de-role-${tag()}`);

  // Entrou pagando 30 (100 -> 70). A troca não cobra de novo: continua em 70.
  await login(page, idx(1, 2), nick("tankA"), {});
  await expectBalance(page, "70 BUF");
});

test("dar vaga da espera com taxa: o diálogo mostra o valor, cobra uma vez e o saldo cai (TASK-093, itens 2 e 3)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}2${Date.now().toString(36)}`;
  const { eventId, eventName } = await startedEvent(page, 2, run, [
    { n: 2, name: "tankB", ledger: "100", slot: "Tank" },
    { n: 3, name: "EsperaDoGuildaVelha", ledger: "100", slot: "Tank" },
  ]);
  // Tank tem uma vaga e já está cheia: EsperaDoGuildaVelha está na espera. O caller abre uma vaga antes de dar.
  await login(page, idx(2, OWNER), nick("owner"), { roles: ["caller"] });
  const event = (await (await page.request.get(`/api/events/${eventId}`)).json()) as { roles: { id: string; name: string }[] };
  const tank = event.roles.find((r) => r.name === "Tank")!;
  const bump = await page.request.patch(`/api/events/${eventId}/roles/${tank.id}/slots`, { headers: { Origin: ORIGIN }, data: { slots: 2 } });
  expect(bump.status()).toBe(200);

  const detail = await openEvent(page, eventName);
  const giveSlot = detail.getByRole("button", { name: `Dar vaga a ${nick("EsperaDoGuildaVelha")}` });
  await expect(giveSlot).toBeVisible();
  await giveSlot.click();
  await page.getByRole("menuitem", { name: /^Tank · da espera/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(`Isso cobra 30 BUF de ${nick("EsperaDoGuildaVelha")}. A presença conta a partir de agora.`)).toBeVisible();
  await snap(page, `dialogo-cobranca-${tag()}`);

  // Clique duplo não manda dois pedidos: só o primeiro sai, e o botão trava enquanto grava.
  const sent: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "PATCH" && req.url().includes("/signups/")) sent.push(req.url());
  });
  await dialog.getByRole("button", { name: "Cobrar 30 BUF e dar a vaga" }).dblclick();
  await expect(page.getByText(`${nick("EsperaDoGuildaVelha")} entrou em Tank. A presença conta a partir de agora.`)).toBeVisible();
  expect(sent).toHaveLength(1);
  await expect(dialog).toHaveCount(0);
  await expect(detail.getByRole("region", { name: "Role Tank" }).getByText(nick("EsperaDoGuildaVelha"))).toBeVisible();

  // Cobrado de verdade no aceite: 100 - 30 (entrada) + 30 (devolvido no início) - 30 (aceite) = 70.
  await login(page, idx(2, 3), nick("EsperaDoGuildaVelha"), {});
  await expectBalance(page, "70 BUF");
  await page.goto("/carteira");
  await expect(page.getByText("Taxa de entrada").first()).toBeVisible();
  await snap(page, `dar-vaga-extrato-${tag()}`);
});

test("saldo insuficiente recusa com a frase da API, sem revelar o saldo (TASK-093, item 3)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}3${Date.now().toString(36)}`;
  const { eventId, eventName } = await startedEvent(page, 3, run, [{ n: 2, name: "healC", ledger: "100", slot: "Healer" }]);
  // Sem saldo nenhum: a busca acha, a cobrança é pedida, e a API recusa a entrada.
  const pobre = await login(page, idx(3, 3), nick("pobreC"), {});
  await login(page, idx(3, OWNER), nick("owner"), { roles: ["caller"] });
  await inCall(page, eventId, 3, [pobre]);

  const detail = await openEvent(page, eventName);
  await detail.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Nick da pessoa" }).fill(nick("pobreC"));
  await dialog.getByRole("button", { name: new RegExp(nick("pobreC")) }).click();
  await dialog.getByRole("button", { name: /^Healer/ }).click();
  await dialog.getByRole("button", { name: "Cobrar 30 BUF e dar a vaga" }).click();

  // Frase da API, tal qual: diz o que falta e não mostra quanto a pessoa tem.
  await expect(page.getByText("Essa pessoa não tem Buffunfa suficiente para a taxa de 30 BUF.")).toBeVisible();
  // Não entrou: o diálogo continua aberto para escolher outra pessoa ou role.
  await expect(dialog).toBeVisible();
  await expect(detail.getByRole("region", { name: "Role Healer" }).getByText(nick("pobreC"))).toHaveCount(0);
  await snap(page, `saldo-insuficiente-${tag()}`);
});

test("adicionar pessoa: busca com estados, role escolhida e cobrança confirmada (TASK-093, item 5)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}4${Date.now().toString(36)}`;
  const { eventId, eventName } = await startedEvent(page, 4, run, [{ n: 2, name: "tankD", ledger: "100", slot: "Tank" }]);
  // Quem entra agora tem saldo e está na call: a cobrança passa, e o teste prova o caminho feliz.
  const riquinho = await login(page, idx(4, 3), nick("riquinhoD"), { ledger: [{ amount: "100", currency: "buffunfa", kind: "split_payout", memo: "presença" }] });
  // Fora da call: aparece no nome, mas o caller não a acha.
  await login(page, idx(4, 4), nick("foraD"), {});
  await login(page, idx(4, OWNER), nick("owner"), { roles: ["caller"] });
  await inCall(page, eventId, 4, [riquinho]);

  const detail = await openEvent(page, eventName);
  await detail.getByRole("button", { name: "Adicionar pessoa" }).click();
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("textbox", { name: "Nick da pessoa" });

  // Antes de digitar, nada é buscado: a tela só pede o mínimo de letras.
  await expect(dialog.getByText("Digite pelo menos duas letras do nick.")).toBeVisible();
  await search.fill("r");
  await expect(dialog.getByText("Digite pelo menos duas letras do nick.")).toBeVisible();

  await search.fill(nick("riquinhoD"));
  await expect(dialog.getByRole("button", { name: new RegExp(nick("riquinhoD")) })).toBeVisible();
  await expect(dialog.getByText("Cobra 30 BUF")).toBeVisible();

  // Caller: quem não está na call não aparece, e o vazio diz por quê.
  await expect(dialog.getByText("Só aparece quem está na call do evento agora. Para adicionar outra pessoa, chame a staff.")).toBeVisible();
  await search.fill(nick("foraD"));
  await expect(dialog.getByText("Ninguém na call com esse nome agora. Para adicionar outra pessoa, chame a staff.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: new RegExp(nick("foraD")) })).toHaveCount(0);

  // Nada encontrado é um estado próprio, não uma lista vazia.
  await search.fill(`zzzzz${tag()}`);
  await expect(dialog.getByText("Ninguém na call com esse nome agora. Para adicionar outra pessoa, chame a staff.")).toBeVisible();

  await search.fill(nick("riquinhoD"));
  await dialog.getByRole("button", { name: new RegExp(nick("riquinhoD")) }).click();
  // Tank está lotada: aparece na lista, desabilitada, com o motivo. Healer tem vaga.
  await expect(dialog.getByRole("button", { name: /^Tank.*lotada/ })).toHaveAttribute("aria-disabled", "true");
  await dialog.getByRole("button", { name: /^Healer/ }).click();

  await expect(dialog.getByText(`Isso cobra 30 BUF de ${nick("riquinhoD")}. A presença conta a partir de agora.`)).toBeVisible();
  await dialog.getByRole("button", { name: "Cobrar 30 BUF e dar a vaga" }).click();
  await expect(page.getByText(`${nick("riquinhoD")} entrou em Healer. A presença conta a partir de agora.`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(detail.getByRole("region", { name: "Role Healer" }).getByText(nick("riquinhoD"))).toBeVisible();
  await snap(page, `adicionar-pessoa-${tag()}`);
});

test("tirar do evento confirma, não devolve a taxa e não promove ninguém da espera (TASK-093, item 4)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}5${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 5, run, [
    { n: 2, name: "tankE", ledger: "100", slot: "Tank" },
    { n: 3, name: "esperaE", ledger: "100", slot: "Tank" },
  ]);
  await login(page, idx(5, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  const tankSection = detail.getByRole("region", { name: "Role Tank" });
  await detail.getByRole("button", { name: `Ações de ${nick("tankE")}` }).click();
  await page.getByRole("menuitem", { name: "Tirar do evento" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(`Tirar ${nick("tankE")} do evento?`)).toBeVisible();
  await expect(dialog.getByText("Não entra na divisão do loot nem recebe Buffunfa de presença.")).toBeVisible();
  await expect(dialog.getByText("A taxa paga não é devolvida.")).toBeVisible();
  await expect(dialog.getByText("Ninguém sobe da espera no lugar dela.")).toBeVisible();
  await expect(dialog.getByText("Se voltar, a presença recomeça na volta.")).toBeVisible();
  // O foco abre em Voltar, nunca no botão que tira.
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeFocused();
  await snap(page, `tirar-do-evento-${tag()}`);
  await dialog.getByRole("button", { name: `Tirar ${nick("tankE")}` }).click();

  await expect(page.getByText(`${nick("tankE")} saiu do evento. Ninguém subiu da espera.`)).toBeVisible();
  await expect(tankSection.getByText(nick("tankE"))).toHaveCount(0);
  // Quem estava na espera continua esperando: a vaga ficou livre e ninguém subiu sozinho.
  await expect(tankSection.getByText(nick("esperaE"))).toBeVisible();
  await expect(tankSection.getByText("Vaga livre.")).toBeVisible();
  await snap(page, `apos-tirar-${tag()}`);

  // Quem saiu não recebe devolução: 100 - 30 de entrada, e o chip continua em 70.
  await login(page, idx(5, 2), nick("tankE"), {});
  await expectBalance(page, "70 BUF");
});

test("role lotada aparece desabilitada com o motivo, nunca escondida (TASK-093, item 6)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}6${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 6, run, [
    { n: 2, name: "tankF", ledger: "100", slot: "Tank" },
    { n: 3, name: "healF", ledger: "100", slot: "Healer" },
  ]);
  await login(page, idx(6, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  // Tank está lotada: a opção aparece para quem está na Healer, desabilitada e com o motivo escrito.
  const trigger = detail.getByRole("button", { name: `Ações de ${nick("healF")}` });
  await trigger.click();
  const tankOption = page.getByRole("menuitem", { name: /^Tank.*lotada/ });
  await expect(tankOption).toBeVisible();
  await expect(tankOption).toHaveAttribute("data-disabled", "");
  await snap(page, `role-lotada-${tag()}`);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("caller que não é dono e membro comum não veem nenhuma ação na lista em andamento (TASK-093, item 8)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}7${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 7, run, [
    { n: 2, name: "tankG", ledger: "100", slot: "Tank" },
    { n: 3, name: "esperaG", ledger: "100", slot: "Tank" },
  ]);

  // Outro caller: enxerga o evento, mas não é dono nem staff, então a lista é só leitura.
  await login(page, idx(7, 4), nick("outroG"), { roles: ["caller"] });
  const detail = await openEvent(page, eventName);
  await expect(detail.getByRole("region", { name: "Role Tank" }).getByText(nick("tankG"))).toBeVisible();
  await expect(detail.getByRole("button", { name: /^Ações de / })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Adicionar pessoa" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: /^Dar vaga/ })).toHaveCount(0);
  await snap(page, `sem-permissao-${tag()}`);

  // Membro comum: a central de eventos não oferece ação nenhuma.
  await login(page, idx(7, 5), nick("membroG"), {});
  await page.goto("/staff/eventos");
  await expect(page.getByRole("button", { name: /^Ações de / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Dar vaga/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Adicionar pessoa" })).toHaveCount(0);
});

test("menu e diálogo funcionam por teclado e devolvem o foco a quem abriu (TASK-093, item 7)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}8${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 8, run, [
    { n: 2, name: "tankH", ledger: "100", slot: "Tank" },
    { n: 3, name: "esperaH", ledger: "100", slot: "Tank" },
  ]);
  await login(page, idx(8, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  // Menu: Enter no gatilho abre, o primeiro item recebe o foco, e Enter manda a troca para a Healer.
  const trigger = detail.getByRole("button", { name: `Ações de ${nick("tankH")}` });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Healer" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText(`${nick("tankH")} foi para Healer`)).toBeVisible();
  // A linha saiu daquela seção: o foco vai para a seção de destino, não para o nada.
  await expect(detail.getByRole("region", { name: "Role Healer" })).toBeFocused();

  // Diálogo: Esc fecha sem mandar nada e devolve o foco ao gatilho da pessoa, que continua na lista.
  const waitTrigger = detail.getByRole("button", { name: `Ações de ${nick("esperaH")}` });
  await waitTrigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Tirar do evento" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(waitTrigger).toBeFocused();
  await expect(detail.getByRole("region", { name: "Role Tank" }).getByText(nick("esperaH"))).toBeVisible();
});

test("dar vaga que falha mantém o diálogo aberto com o erro, e tentar de novo grava (TASK-093, erro no diálogo)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}7${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 7, run, [
    { n: 2, name: "tankG", ledger: "100", slot: "Tank" },
    { n: 3, name: "esperaG", ledger: "100", slot: "Tank" },
  ]);
  await login(page, idx(7, OWNER), nick("owner"), { roles: ["caller"] });

  // Só a primeira gravação falha: o servidor responde 500 e a tela tem que segurar o diálogo.
  let failed = false;
  await page.route("**/api/events/*/signups/*", async (route) => {
    if (route.request().method() === "PATCH" && !failed) {
      failed = true;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada no servidor." }) });
    } else await route.continue();
  });

  const detail = await openEvent(page, eventName);
  await detail.getByRole("button", { name: `Dar vaga a ${nick("esperaG")}` }).click();
  await page.getByRole("menuitem", { name: /^Healer/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cobrar 30 BUF e dar a vaga" }).click();

  // O erro aparece dentro do diálogo, que continua aberto; nada de só um toast.
  await expect(dialog.getByRole("alert")).toHaveText("Falha simulada no servidor.");
  await expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  await snap(page, `erro-no-dialogo-${tag()}`);

  await dialog.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByText(`${nick("esperaG")} entrou em Healer. A presença conta a partir de agora.`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(detail.getByRole("region", { name: "Role Healer" }).getByText(nick("esperaG"))).toBeVisible();
});

test("tirar alguém muda a contagem da role na hora e o diálogo abre em Voltar (TASK-093, contagem)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}8${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(page, 8, run, [{ n: 2, name: "tankH", ledger: "100", slot: "Tank" }]);
  await login(page, idx(8, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  const tankSection = detail.getByRole("region", { name: "Role Tank" });
  await expect(tankSection.getByText("1/1", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: `Ações de ${nick("tankH")}` }).click();
  await page.getByRole("menuitem", { name: "Tirar do evento" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Voltar" })).toBeFocused();
  await dialog.getByRole("button", { name: `Tirar ${nick("tankH")}` }).click();

  // Sem esperar o ciclo de 10 segundos da tela: a contagem da role muda logo depois da gravação.
  await expect(tankSection.getByText("0/1", { exact: true })).toBeVisible({ timeout: 3000 });
  await expect(tankSection.getByText("Vaga livre.")).toBeVisible();
});

test("evento sem taxa: a faixa da espera não fala de taxa e dar vaga não abre cobrança (TASK-093, sem taxa)", async ({ page }) => {
  test.setTimeout(150_000);
  const run = `${tag()}9${Date.now().toString(36)}`;
  const { eventName } = await startedEvent(
    page,
    9,
    run,
    [
      { n: 2, name: "tankI", slot: "Tank" },
      { n: 3, name: "esperaI", slot: "Tank" },
    ],
    { fee: "0" },
  );
  await login(page, idx(9, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  const tankSection = detail.getByRole("region", { name: "Role Tank" });
  await expect(tankSection.getByText("Ninguém sobe sozinho depois do início. Escolha quem entra.")).toBeVisible();
  await expect(tankSection.getByText(/taxa/)).toHaveCount(0);

  await detail.getByRole("button", { name: `Dar vaga a ${nick("esperaI")}` }).click();
  await page.getByRole("menuitem", { name: /^Healer/ }).click();
  // Sem taxa não há o que cobrar: o aceite vai direto, sem diálogo.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(`${nick("esperaI")} entrou em Healer. A presença conta a partir de agora.`)).toBeVisible();
});

test("dez roles no celular: o menu cabe na tela, rola e lista todas as outras roles (TASK-093, muitas roles)", async ({ page }) => {
  test.skip(!isMobile(), "conferência de altura do menu só no celular (390px)");
  test.setTimeout(150_000);
  const run = `${tag()}10${Date.now().toString(36)}`;
  const extra = Array.from({ length: 4 }, (_, i) => `Papel ${i + 1} ${RUN}`);
  const names = ["Tank", "Healer", "DPS Melee", "DPS Range", "Scout", "Support", ...extra];
  const { eventName } = await startedEvent(page, 10, run, [{ n: 2, name: "tankJ", ledger: "100", slot: "Tank" }], { roles: names });
  await login(page, idx(10, OWNER), nick("owner"), { roles: ["caller"] });

  const detail = await openEvent(page, eventName);
  await detail.getByRole("button", { name: `Ações de ${nick("tankJ")}` }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("Trocar de role")).toBeVisible();
  const box = await menu.boundingBox();
  const viewport = page.viewportSize()!;
  // Altura máxima pelo espaço disponível: o menu não passa da tela, e o que não cabe rola dentro dele.
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  const last = menu.getByRole("menuitem", { name: extra[extra.length - 1] });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await snap(page, `dez-roles-${tag()}`);
});
