import "reflect-metadata";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, insertLedgerEntry, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { GuildLedgerPageDto, Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { GUILD_LEDGER_DRAIN_TIMEOUT_MS } from "./guild-ledger.controller.js";
import { parseEnv } from "../config/env.js";
import { DB_HANDLE } from "../db/db.module.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP do extrato da guilda não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

/**
 * Extrato geral da guilda (TASK-099) pela HTTP. O que importa aqui: membro e caller recebem 403 nas duas
 * rotas (a regra deles é presa ao próprio id, então `read Wallet` sozinho deixaria passar), filtro inválido
 * é 400 em português, o CSV protege fórmula em todo texto livre e sai completo mesmo com mais de uma página,
 * e JSON e CSV devolvem as mesmas linhas para o mesmo filtro.
 */
describe.skipIf(!baseUrl)("GET /api/admin/ledger e /api/admin/ledger.csv (TASK-099)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_guild_ledger`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: "123456789012345678",
      DATABASE_URL: target.toString(),
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      PUBLIC_URL,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    // Prazo de envio parado curto: o teste do cliente que não lê não espera os 60s de produção.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] })
      .overrideProvider(GUILD_LEDGER_DRAIN_TIMEOUT_MS)
      .useValue(300)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function user(roles: Role[], nick?: string) {
    const discordId = `9700000000000000${String(++seq).padStart(2, "0")}`;
    const u = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `g${seq}` });
    for (const role of roles) await grantRole(handle.db, u.id, role);
    if (nick) await handle.db.execute(sql`update users set game_nick = ${nick} where id = ${u.id}`);
    const { token } = await createSession(handle.db, u.id, new Date(Date.now() + 3_600_000));
    return { id: u.id, cookie: `ah_session=${token}` };
  }

  const get = (path: string, cookie: string | null) => {
    const req = request(app.getHttpServer()).get(path);
    if (cookie) req.set("Cookie", cookie);
    return req;
  };

  /** CSV pelo HTTP cru: o teste controla quando lê e quando desconecta. */
  function csvRequest(path: string, cookie: string): Promise<IncomingMessage> {
    const { port } = app.getHttpServer().address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, headers: { Cookie: cookie } }, resolve);
      req.on("error", reject);
      req.end();
    });
  }

  /**
   * Espia só as consultas de página do extrato. `listGuildLedger` é o único `select` que traz `reversedBy`;
   * a checagem de sessão também passa pelo `db.select` e não pode entrar na conta.
   */
  function espiaPaginas(fail?: (pagina: number) => boolean) {
    const db = app.get<DbHandle>(DB_HANDLE).db;
    const select = db.select.bind(db) as typeof db.select;
    let paginas = 0;
    const spy = vi.spyOn(db, "select").mockImplementation(((...args: Parameters<typeof select>) => {
      const campos = args[0] as Record<string, unknown> | undefined;
      if (campos && "reversedBy" in campos) {
        paginas += 1;
        if (fail?.(paginas)) throw new Error("falha simulada do banco");
      }
      return select(...args);
    }) as typeof select);
    return { spy, paginas: () => paginas };
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const JSON_PATH = "/api/admin/ledger";
  const CSV_PATH = "/api/admin/ledger.csv";

  it("staff lê o extrato geral em JSON, com prata em string, pessoa e sem cache (AC#1)", async () => {
    const staff = await user(["member", "staff"]);
    const alvo = await user(["member"], "NickAlvo");
    await insertLedgerEntry(handle.db, { currency: "silver", userId: alvo.id, amount: 1_000_000n, kind: "split_payout", createdBy: staff.id, memo: "Split" });

    const res = await get(JSON_PATH, staff.cookie);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.body as GuildLedgerPageDto;
    const row = body.entries.find((e) => e.person.id === alvo.id);
    expect(row).toMatchObject({ person: { id: alvo.id, name: "NickAlvo" }, amount: "1000000", currency: "silver", kind: "split_payout", memo: "Split" });
    expect(row!.author).toEqual({ id: staff.id, name: expect.any(String) });
    expect(row!.event).toBeNull();
    expect(body.nextCursor).toBeNull();
  });

  it("admin também lê, em JSON e em CSV (AC#7)", async () => {
    const admin = await user(["member", "admin"]);
    expect((await get(JSON_PATH, admin.cookie)).status).toBe(200);
    expect((await get(CSV_PATH, admin.cookie)).status).toBe(200);
  });

  it("membro e caller recebem 403 nas duas rotas, sem vazar valor (AC#7)", async () => {
    const alvo = await user(["member"]);
    await insertLedgerEntry(handle.db, { currency: "silver", userId: alvo.id, amount: 9_999_991n, kind: "split_payout", memo: "prata alheia" });
    const membro = await user(["member"]);
    const caller = await user(["member", "caller"]);

    for (const who of [membro, caller]) {
      for (const path of [JSON_PATH, CSV_PATH]) {
        const res = await get(path, who.cookie);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body) + (res.text ?? "")).not.toContain("9999991");
      }
    }
  });

  it("sem sessão é 401 nas duas rotas (AC#7)", async () => {
    expect((await get(JSON_PATH, null)).status).toBe(401);
    expect((await get(CSV_PATH, null)).status).toBe(401);
  });

  it("filtro inválido é 400 em português, nas duas rotas, e nunca é ignorado em silêncio", async () => {
    const staff = await user(["member", "staff"]);
    const cases = [
      "kind=tipo_inventado",
      "currency=dolar",
      "from=2026-02-30",
      "from=2026-03-10&to=2026-03-09",
      "limit=0",
      "limit=201",
      "eventId=nao-e-uuid",
      "evento=11111111-2222-4333-8444-555555555555",
      "cursor=lixo",
    ];
    for (const query of cases) {
      for (const path of [JSON_PATH, CSV_PATH]) {
        const res = await get(`${path}?${query}`, staff.cookie);
        expect(res.status, `${path}?${query}`).toBe(400);
        expect(res.body.message).toEqual(expect.any(String));
      }
    }
  });

  it("CSV não aceita cursor nem limite: recusa com 400 em vez de ignorar (o CSV traz o filtro inteiro)", async () => {
    const staff = await user(["member", "staff"]);
    expect((await get(`${CSV_PATH}?limit=10`, staff.cookie)).status).toBe(400);
    expect((await get(`${CSV_PATH}?cursor=${encodeURIComponent("2026-03-10T00:00:00.000Z|11111111-2222-4333-8444-555555555555")}`, staff.cookie)).status).toBe(400);
  });

  it("CSV protege nome, evento, descrição e autor contra fórmula, e escapa aspas, ponto e vírgula e quebra de linha (AC#6)", async () => {
    const staff = await user(["member", "staff"]);
    const hostil = await user(["member"], '=HYPERLINK("http://x";"clique")');
    const plus = await user(["member"], " +1");
    const memo = 'Atenção: "urgente"; ver\nlinha 2';
    await insertLedgerEntry(handle.db, { currency: "silver", userId: hostil.id, amount: -20n, kind: "adjustment", createdBy: staff.id, memo });
    await insertLedgerEntry(handle.db, { currency: "silver", userId: plus.id, amount: 15n, kind: "adjustment", createdBy: staff.id, memo: "=SOMA(A1)" });

    const res = await get(`${CSV_PATH}?userId=${hostil.id}`, staff.cookie);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="extrato-guilda_inicio_a_\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.text.charCodeAt(0)).toBe(0xfeff);
    expect(res.text).toContain("'=HYPERLINK(\"\"http://x\"\";\"\"clique\"\")");
    expect(res.text).toContain('"Atenção: ""urgente""; ver\nlinha 2"');
    expect(res.text).toContain("-20");

    const plusRes = await get(`${CSV_PATH}?userId=${plus.id}`, staff.cookie);
    expect(plusRes.text).toContain("' +1");
    expect(plusRes.text).toContain("'=SOMA(A1)");
    // Valor negativo é número: não ganha apóstrofo.
    expect(res.text).not.toContain("'-20");
  });

  it("entryId devolve só o lançamento pedido, em qualquer caixa; id inválido é 400; membro recebe 403 (link de estorno)", async () => {
    const staff = await user(["member", "staff"]);
    const alvo = await user(["member"], "AlvoEstorno");
    const original = await insertLedgerEntry(handle.db, { currency: "silver", userId: alvo.id, amount: 7n, kind: "adjustment", createdBy: staff.id, memo: "original" });
    await insertLedgerEntry(handle.db, { currency: "silver", userId: alvo.id, amount: 8n, kind: "adjustment", createdBy: staff.id, memo: "outro" });
    const porId = await get(`${JSON_PATH}?entryId=${original.id.toUpperCase()}`, staff.cookie);
    expect(porId.status).toBe(200);
    expect((porId.body as GuildLedgerPageDto).entries.map((e) => e.id)).toEqual([original.id]);
    const invalido = await get(`${JSON_PATH}?entryId=nao-e-uuid`, staff.cookie);
    expect(invalido.status).toBe(400);
    expect(invalido.body.message).toContain("Lançamento inválido");
    const membro = await user(["member"]);
    expect((await get(`${JSON_PATH}?entryId=${original.id}`, membro.cookie)).status).toBe(403);
    expect((await get(`${CSV_PATH}?entryId=${original.id}`, membro.cookie)).status).toBe(403);
  });

  it("CSV com mais de 200 linhas sai completo, em lotes pelo cursor (AC#6)", async () => {
    const staff = await user(["member", "staff"]);
    const grande = await user(["member"], "Muitos");
    const total = 250;
    for (let i = 0; i < total; i++) {
      await insertLedgerEntry(handle.db, { currency: "silver", userId: grande.id, amount: BigInt(i + 1), kind: "adjustment", createdBy: staff.id, memo: `linha ${i}` });
    }
    const res = await get(`${CSV_PATH}?userId=${grande.id}`, staff.cookie);
    expect(res.status).toBe(200);
    const lines = res.text.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
    // Cabeçalho mais as 250 linhas, sem perder nenhuma na fronteira das páginas de 200.
    expect(lines).toHaveLength(total + 1);
    const ids = lines.slice(1).map((line) => line.split(";")[8]);
    expect(new Set(ids).size).toBe(total);
  });

  it("JSON e CSV devolvem as mesmas linhas, na mesma ordem, para o mesmo filtro (AC#5)", async () => {
    const staff = await user(["member", "staff"]);
    const par = await user(["member"], "Par");
    for (let i = 0; i < 12; i++) {
      await insertLedgerEntry(handle.db, { currency: i % 2 ? "silver" : "buffunfa", userId: par.id, amount: BigInt(i + 1), kind: "adjustment", createdBy: staff.id, memo: `p${i}` });
    }
    const filter = `userId=${par.id}`;
    const json = (await get(`${JSON_PATH}?${filter}&limit=200`, staff.cookie)).body as GuildLedgerPageDto;
    const csv = (await get(`${CSV_PATH}?${filter}`, staff.cookie)).text.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean).slice(1);

    expect(csv).toHaveLength(json.entries.length);
    expect(csv.map((line) => line.split(";")[8])).toEqual(json.entries.map((e) => e.id));
    expect(csv.map((line) => line.split(";")[4])).toEqual(json.entries.map((e) => e.amount));
  });

  it("JSON pagina pelo cursor sem pular nem repetir (AC#5)", async () => {
    const staff = await user(["member", "staff"]);
    const pag = await user(["member"]);
    for (let i = 0; i < 5; i++) await insertLedgerEntry(handle.db, { currency: "silver", userId: pag.id, amount: 1n, kind: "adjustment", memo: `pg${i}` });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q = `userId=${pag.id}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const body = (await get(`${JSON_PATH}?${q}`, staff.cookie)).body as GuildLedgerPageDto;
      seen.push(...body.entries.map((e) => e.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  /**
   * Cliente que some no meio do CSV: o servidor tem de parar de consultar. Conta-se `db.select` (uma chamada
   * por página). Lançamentos grandes enchem o buffer do socket, então a escrita espera o `drain`; ao cliente
   * sumir, o `close` libera a espera e o gerador é encerrado antes da próxima página.
   */
  it("cliente que desconecta no meio do CSV: o servidor para de consultar as páginas (A.3)", async () => {
    const staff = await user(["member", "staff"]);
    const grande = await user(["member"], "Desconecta");
    const total = 2000;
    await handle.db.execute(
      sql`insert into ledger_entries (user_id, amount, currency, kind, created_by, memo) select ${grande.id}::uuid, g, 'silver', 'adjustment', ${staff.id}::uuid, repeat('x', 8000) from generate_series(1, ${total}) g`,
    );
    const pages = Math.ceil(total / 200);
    const { spy, paginas } = espiaPaginas();
    try {
      const res = await csvRequest(`${CSV_PATH}?userId=${grande.id}`, staff.cookie);
      await new Promise<void>((resolve) => res.once("data", () => resolve()));
      res.destroy();
      await sleep(300);
      const parado = paginas();
      await sleep(300);
      expect(paginas()).toBe(parado);
      expect(parado).toBeLessThan(pages);
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * Cliente que para de ler sem fechar a conexão segura o envio cheio. Sem prazo, o servidor esperaria para
   * sempre: aqui o prazo (injetado em 300ms) corta a conexão e a consulta para de puxar páginas.
   */
  it("cliente que para de ler sem fechar: o servidor corta depois do prazo sem avanço (A.3)", async () => {
    const staff = await user(["member", "staff"]);
    const parado = await user(["member"], "Parado");
    await handle.db.execute(
      sql`insert into ledger_entries (user_id, amount, currency, kind, created_by, memo) select ${parado.id}::uuid, g, 'silver', 'adjustment', ${staff.id}::uuid, repeat('y', 8000) from generate_series(1, 2000) g`,
    );
    const pages = Math.ceil(2000 / 200);
    const { spy, paginas } = espiaPaginas();
    try {
      const res = await csvRequest(`${CSV_PATH}?userId=${parado.id}`, staff.cookie);
      res.pause();
      // Passado o prazo, o servidor corta o socket. Com a leitura parada o FIN não aparece; ao retomar, a resposta
      // termina incompleta (aborta), e não como um arquivo completo.
      await sleep(1_000);
      const fim = new Promise<void>((resolve, reject) => {
        const limite = setTimeout(() => reject(new Error("o servidor não cortou o cliente parado")), 5_000);
        const acabou = () => {
          clearTimeout(limite);
          resolve();
        };
        res.once("aborted", acabou);
        res.once("error", () => undefined);
        res.once("end", acabou);
        res.once("close", acabou);
      });
      res.resume();
      await fim;
      expect(res.complete).toBe(false);
      expect(paginas()).toBeLessThan(pages);
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * Erro de banco no meio do CSV (a segunda página falha): o download tem de falhar, não terminar como se
   * estivesse completo. Quem baixa vê erro de transferência, não um arquivo que parece inteiro e não é.
   */
  it("erro de banco no meio do CSV: o download falha em vez de terminar como completo (A.3)", async () => {
    const staff = await user(["member", "staff"]);
    const grande = await user(["member"], "Falha");
    const total = 600;
    await handle.db.execute(
      sql`insert into ledger_entries (user_id, amount, currency, kind, created_by, memo) select ${grande.id}::uuid, g, 'silver', 'adjustment', ${staff.id}::uuid, 'falha ' || g from generate_series(1, ${total}) g`,
    );
    const { spy } = espiaPaginas((pagina) => pagina === 2);
    try {
      // Dependendo de quando o socket cai, o cliente vê a resposta cortada ou um reset antes do cabeçalho.
      const outcome = await csvRequest(`${CSV_PATH}?userId=${grande.id}`, staff.cookie).then(
        (res) =>
          new Promise<{ completo: boolean; corpo: string }>((resolve) => {
            let corpo = "";
            res.on("data", (chunk: Buffer) => {
              corpo += chunk.toString("utf8");
            });
            res.on("end", () => resolve({ completo: true, corpo }));
            res.on("error", () => resolve({ completo: false, corpo }));
            res.on("aborted", () => resolve({ completo: false, corpo }));
            res.on("close", () => resolve({ completo: false, corpo }));
          }),
        () => ({ completo: false, corpo: "" }),
      );
      expect(outcome.completo).toBe(false);
      const linhas = outcome.corpo.split("\r\n").filter((line) => line.includes("falha "));
      expect(linhas.length).toBeLessThan(total);
    } finally {
      spy.mockRestore();
    }
    // Depois da falha o servidor segue de pé: a rota volta a responder.
    const depois = await get(`${CSV_PATH}?userId=${grande.id}`, staff.cookie);
    expect(depois.status).toBe(200);
  });
});
