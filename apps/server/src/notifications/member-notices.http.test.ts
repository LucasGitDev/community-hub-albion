import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, grantRole, insertLedgerEntry, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { ShopCatalogResponse, ShopItemDto } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import type { MemberNotice } from "../domain/member-notice.js";
import { FakeMemberNotifier } from "./fake-member-notifier.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de aviso no privado não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

/**
 * Avisos no privado de saque e pedido da loja (TASK-109, decisões 1 e 5). Prova três coisas nas rotas reais: o aviso
 * certo para cada transição, nenhum aviso quando quem age é o próprio dono, e nenhum aviso quando a transição não
 * aconteceu (recusa, clique repetido). O aviso sai depois do commit: a requisição só responde depois de gravar.
 */
describe.skipIf(!baseUrl)("avisos no privado de saque e loja (TASK-109)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let seq = 0;
  const notifier = new FakeMemberNotifier();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_member_notices`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, memberNotifier: notifier })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  beforeEach(() => {
    notifier.notices.length = 0;
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  async function member(roles: ("member" | "staff" | "admin")[] = ["member"], silver = 0n, buffunfa = 0n) {
    const discordId = `9710000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `aviso${seq}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    if (silver !== 0n) await insertLedgerEntry(handle.db, { currency: "silver", userId: user.id, amount: silver, kind: "split_payout", memo: "saldo" });
    if (buffunfa !== 0n) await insertLedgerEntry(handle.db, { currency: "buffunfa", userId: user.id, amount: buffunfa, kind: "split_payout", memo: "saldo" });
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { id: user.id, cookie: `ah_session=${token}` };
  }

  const post = (path: string, cookie: string, body: unknown) =>
    request(app.getHttpServer()).post(path).set("Cookie", cookie).set("Origin", PUBLIC_URL).send(body as object);

  async function item(cookie: string, body: Record<string, unknown>): Promise<ShopItemDto> {
    const res = await post("/api/shop/items", cookie, body);
    expect(res.status).toBe(201);
    return res.body as ShopItemDto;
  }

  /** Pedido reservado por um comprador com Buffunfa; devolve o pedido e as pessoas. */
  async function ordered(itemName = "Bolsa T8") {
    const staff = await member(["member", "staff"]);
    const it_ = await item(staff.cookie, { name: itemName, price: "300", stock: 5 });
    const comprador = await member(["member"], 0n, 5_000n);
    const order = ((await post("/api/shop/orders", comprador.cookie, { itemId: it_.id }).expect(201)).body as ShopCatalogResponse).orders[0]!;
    notifier.notices.length = 0;
    return { staff, comprador, order };
  }

  /** Saque pendente de um membro, pedido por ele mesmo (não gera aviso). */
  async function pending(silver: bigint, amount: string) {
    const owner = await member(["member"], silver);
    const res = await post("/api/me/withdrawals", owner.cookie, { amount }).expect(201);
    notifier.notices.length = 0;
    return { owner, id: (res.body as { withdrawals: { id: string }[] }).withdrawals[0]!.id };
  }

  const only = (): MemberNotice => {
    expect(notifier.notices).toHaveLength(1);
    return notifier.notices[0]!;
  };

  describe("saque", () => {
    it("aprovado, recusado (com o motivo) e pago avisam o dono, com o valor certo", async () => {
      const staff = await member(["member", "staff"]);

      const a = await pending(1_000_000n, "400000");
      await post(`/api/withdrawals/${a.id}/approve`, staff.cookie, {}).expect(200);
      expect(only()).toEqual({ kind: "withdrawal_approved", userId: a.owner.id, amount: 400_000n });

      const b = await pending(1_000_000n, "100000");
      await post(`/api/withdrawals/${b.id}/reject`, staff.cookie, { note: "saldo não bate com o jogo" }).expect(200);
      expect(only()).toEqual({ kind: "withdrawal_rejected", userId: b.owner.id, amount: 100_000n, reason: "saldo não bate com o jogo" });

      const c = await pending(1_000_000n, "200000");
      await post(`/api/withdrawals/${c.id}/approve`, staff.cookie, {}).expect(200);
      notifier.notices.length = 0;
      await post(`/api/withdrawals/${c.id}/settle`, staff.cookie, { note: "pago pelo banco de Martlock" }).expect(200);
      expect(only()).toEqual({ kind: "withdrawal_settled", userId: c.owner.id, amount: 200_000n });
    });

    it("recusa de transição não avisa, e clique repetido não avisa de novo", async () => {
      const staff = await member(["member", "staff"]);
      const a = await pending(1_000_000n, "50000");
      await post(`/api/withdrawals/${a.id}/reject`, staff.cookie, { note: "motivo" }).expect(200);
      expect(notifier.notices).toHaveLength(1);
      await post(`/api/withdrawals/${a.id}/reject`, staff.cookie, { note: "motivo" }).expect(409);
      expect(notifier.notices).toHaveLength(1);
    });

    it("saque aberto pela staff avisa que foi aberto, com o motivo; já pago no jogo sai um aviso só, dizendo que está pago", async () => {
      const staff = await member(["member", "staff"]);
      const admin = await member(["member", "admin"]);
      const dono = await member(["member"], 1_000_000n);

      await post("/api/withdrawals", staff.cookie, { userId: dono.id, amount: "30000", reason: "combinado no call" }).expect(201);
      expect(only()).toEqual({ kind: "withdrawal_opened", userId: dono.id, amount: 30_000n, paid: false, reason: "combinado no call" });

      notifier.notices.length = 0;
      await post("/api/withdrawals", admin.cookie, { userId: dono.id, amount: "20000", reason: "pago no jogo ontem", paidInGame: true }).expect(201);
      expect(only()).toEqual({ kind: "withdrawal_opened", userId: dono.id, amount: 20_000n, paid: true, reason: "pago no jogo ontem" });
    });

    it("quem abre ou decide o próprio saque não recebe aviso", async () => {
      const admin = await member(["member", "admin"], 1_000_000n);
      const own = await post("/api/me/withdrawals", admin.cookie, { amount: "10000" }).expect(201);
      const id = (own.body as { withdrawals: { id: string }[] }).withdrawals[0]!.id;
      await post(`/api/withdrawals/${id}/approve`, admin.cookie, {}).expect(200);
      expect(notifier.notices).toEqual([]);
    });
  });

  describe("pedido da loja", () => {
    it("pego, entregue, recusado, cancelado pela staff e estornado avisam o comprador com o item e o preço", async () => {
      const a = await ordered("Ping de evento");
      await post(`/api/shop/orders/${a.order.id}/claim`, a.staff.cookie, {}).expect(200);
      expect(only()).toEqual({ kind: "shop_claimed", userId: a.comprador.id, itemName: "Ping de evento", price: 300n });

      notifier.notices.length = 0;
      await post(`/api/shop/orders/${a.order.id}/deliver`, a.staff.cookie, { note: "banco de Martlock" }).expect(200);
      expect(only()).toEqual({ kind: "shop_delivered", userId: a.comprador.id, itemName: "Ping de evento", price: 300n });

      notifier.notices.length = 0;
      await post(`/api/shop/orders/${a.order.id}/refund`, a.staff.cookie, { note: "item errado" }).expect(200);
      expect(only()).toEqual({ kind: "shop_refunded", userId: a.comprador.id, itemName: "Ping de evento", price: 300n, reason: "item errado" });

      const b = await ordered("Capa de guilda");
      await post(`/api/shop/orders/${b.order.id}/reject`, b.staff.cookie, { note: "item saiu do jogo" }).expect(200);
      expect(only()).toEqual({ kind: "shop_rejected", userId: b.comprador.id, itemName: "Capa de guilda", price: 300n, reason: "item saiu do jogo" });

      const c = await ordered("Pão de guilda");
      await post(`/api/shop/orders/${c.order.id}/claim`, c.staff.cookie, {}).expect(200);
      notifier.notices.length = 0;
      await post(`/api/shop/orders/${c.order.id}/cancel`, c.staff.cookie, { note: "desistiu no voice" }).expect(200);
      expect(only()).toEqual({ kind: "shop_cancelled", userId: c.comprador.id, itemName: "Pão de guilda", price: 300n, reason: "desistiu no voice" });
    });

    it("o comprador que cancela o próprio pedido não recebe aviso; devolver à fila também não avisa", async () => {
      const a = await ordered();
      await post(`/api/shop/orders/${a.order.id}/cancel`, a.comprador.cookie, {}).expect(200);
      expect(notifier.notices).toEqual([]);

      const b = await ordered();
      await post(`/api/shop/orders/${b.order.id}/claim`, b.staff.cookie, {}).expect(200);
      notifier.notices.length = 0;
      await post(`/api/shop/orders/${b.order.id}/release`, b.staff.cookie, {}).expect(200);
      expect(notifier.notices).toEqual([]);
    });

    it("transição recusada (pedido já entregue) não avisa de novo", async () => {
      const a = await ordered();
      await post(`/api/shop/orders/${a.order.id}/claim`, a.staff.cookie, {}).expect(200);
      await post(`/api/shop/orders/${a.order.id}/deliver`, a.staff.cookie, { note: "ok" }).expect(200);
      notifier.notices.length = 0;
      await post(`/api/shop/orders/${a.order.id}/deliver`, a.staff.cookie, { note: "ok" }).expect(409);
      expect(notifier.notices).toEqual([]);
    });
  });

  it("notificador que lança não muda a resposta nem a gravação (AC#3)", async () => {
    const staff = await member(["member", "staff"]);
    const saque = await pending(1_000_000n, "400000");
    const pedido = await ordered("Bolsa que falha");
    const original = notifier.notify.bind(notifier);
    notifier.notify = () => {
      throw new Error("notificador quebrado");
    };
    try {
      const aprovado = await post(`/api/withdrawals/${saque.id}/approve`, staff.cookie, {});
      expect(aprovado.status).toBe(200);
      expect(aprovado.body.status).toBe("approved");
      const pego = await post(`/api/shop/orders/${pedido.order.id}/claim`, pedido.staff.cookie, {});
      expect(pego.status).toBe(200);
      expect(pego.body.status).toBe("claimed");
    } finally {
      notifier.notify = original;
    }
  });
});
