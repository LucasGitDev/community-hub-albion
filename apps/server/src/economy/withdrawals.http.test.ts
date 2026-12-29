import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, getLedgerBalance, getWithdrawalBalance, grantRole, insertLedgerEntry, revokeRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import type { Role } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes HTTP de saque não podem ser pulados");

const PUBLIC_URL = "http://localhost:3000";

describe.skipIf(!baseUrl)("saque HTTP (TASK-030, Q11/Q12/Q24/Q25)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let seq = 0;
  const timeline = new FakeTimelinePublisher();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_withdrawals`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  /** Usuário com papéis e, opcionalmente, saldo de prata já no ledger. */
  async function actor(roles: Role[], silver = 0n) {
    const discordId = `9400000000000000${String(++seq).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `w${seq}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    if (silver !== 0n) await insertLedgerEntry(handle.db, { currency: "silver", userId: user.id, amount: silver, kind: "split_payout", memo: "saldo" });
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { id: user.id, discordId, cookie: `ah_session=${token}` };
  }

  const server = () => app.getHttpServer();
  const post = (path: string, cookie: string | null, body: unknown = {}, origin: string | null = PUBLIC_URL) => {
    const req = request(server()).post(path);
    if (origin) req.set("Origin", origin);
    if (cookie) req.set("Cookie", cookie);
    return req.send(body as object);
  };
  const get = (path: string, cookie: string | null) => {
    const req = request(server()).get(path);
    if (cookie) req.set("Cookie", cookie);
    return req;
  };

  /** Membro com saldo que já pediu um saque `pending`. */
  async function pendingOf(silver: bigint, amount: string) {
    const member = await actor(["member"], silver);
    const res = await post("/api/me/withdrawals", member.cookie, { amount });
    expect(res.status).toBe(201);
    return { member, id: (res.body as { withdrawals: { id: string }[] }).withdrawals[0]!.id };
  }

  describe("pedido do membro (AC#1, AC#2)", () => {
    it("cria o pendente, reserva o saldo e não mexe no ledger", async () => {
      const member = await actor(["member"], 1_000_000n);
      const res = await post("/api/me/withdrawals", member.cookie, { amount: "400000" });
      expect(res.status).toBe(201);
      expect(res.body.balance).toEqual({ balance: "1000000", reserved: "400000", available: "600000" });
      expect(res.body.withdrawals).toHaveLength(1);
      expect(res.body.withdrawals[0]).toMatchObject({ amount: "400000", status: "pending", userId: member.id, ledgerEntryId: null });
      expect(await getLedgerBalance(handle.db, member.id, "silver")).toBe(1_000_000n);
    });

    it("aceita 1 de prata: não existe valor mínimo (Q12 revisado)", async () => {
      const member = await actor(["member"], 10n);
      expect((await post("/api/me/withdrawals", member.cookie, { amount: 1 })).status).toBe(201);
    });

    it("409 acima do disponível e 400 em valor inválido", async () => {
      const member = await actor(["member"], 100n);
      const over = await post("/api/me/withdrawals", member.cookie, { amount: "101" });
      expect(over.status).toBe(409);
      expect(over.body.message).toContain("100");
      expect((await post("/api/me/withdrawals", member.cookie, { amount: 0 })).status).toBe(400);
      expect((await post("/api/me/withdrawals", member.cookie, { amount: "abc" })).status).toBe(400);
      expect((await post("/api/me/withdrawals", member.cookie, { amount: 1.5 })).status).toBe(400);
    });

    it("409 com saldo negativo (Q24)", async () => {
      const member = await actor(["member"], 1_000n);
      await insertLedgerEntry(handle.db, { currency: "silver", userId: member.id, amount: -2_000n, kind: "adjustment", memo: "estorno" });
      const res = await post("/api/me/withdrawals", member.cookie, { amount: "1" });
      expect(res.status).toBe(409);
      expect(res.body.message).toContain("negativo");
    });

    it("401 sem sessão e 403 de outra origem (CSRF)", async () => {
      const member = await actor(["member"], 1_000n);
      expect((await post("/api/me/withdrawals", null, { amount: "1" })).status).toBe(401);
      expect((await post("/api/me/withdrawals", member.cookie, { amount: "1" }, "https://evil.example")).status).toBe(403);
      expect((await get("/api/me/withdrawals", null)).status).toBe(401);
    });
  });

  describe("segurança: ninguém age nem lê no nome de outro (AC#6)", () => {
    it("userId no corpo do pedido é ignorado: o saque nasce do dono da sessão", async () => {
      const vitima = await actor(["member"], 1_000_000n);
      const atacante = await actor(["member"], 5_000n);
      const res = await post("/api/me/withdrawals", atacante.cookie, { amount: "5000", userId: vitima.id });
      expect(res.status).toBe(201);
      expect(res.body.withdrawals[0].userId).toBe(atacante.id);
      // O saldo da vítima não foi tocado.
      expect(await getWithdrawalBalance(handle.db, vitima.id)).toMatchObject({ reserved: 0n, available: 1_000_000n });
    });

    it("GET /me/withdrawals só devolve os saques e o saldo de quem está logado", async () => {
      const { member: outro } = await pendingOf(500_000n, "200000");
      const atacante = await actor(["member"], 0n);
      const res = await get("/api/me/withdrawals", atacante.cookie);
      expect(res.status).toBe(200);
      expect(res.body.withdrawals).toEqual([]);
      expect(res.body.balance).toEqual({ balance: "0", reserved: "0", available: "0" });
      expect(JSON.stringify(res.body)).not.toContain(outro.id);
    });

    it("membro pedindo a lista de outro leva 403, e sem filtro só vê a própria", async () => {
      const { member: dono } = await pendingOf(300_000n, "100000");
      const atacante = await actor(["member"], 50_000n);
      await post("/api/me/withdrawals", atacante.cookie, { amount: "50000" });
      expect((await get(`/api/withdrawals?userId=${dono.id}`, atacante.cookie)).status).toBe(403);
      const mine = await get("/api/withdrawals", atacante.cookie);
      expect(mine.status).toBe(200);
      expect(mine.body.withdrawals.every((w: { userId: string }) => w.userId === atacante.id)).toBe(true);
    });

    it("saque de outro membro responde 404: nem a existência do id vaza", async () => {
      const { id } = await pendingOf(300_000n, "100000");
      const atacante = await actor(["member"], 0n);
      expect((await get(`/api/withdrawals/${id}`, atacante.cookie)).status).toBe(404);
      // A staff, essa sim, enxerga.
      const staff = await actor(["member", "staff"]);
      expect((await get(`/api/withdrawals/${id}`, staff.cookie)).status).toBe(200);
    });

    it("membro não aprova, não recusa e não liquida (403), inclusive o próprio saque", async () => {
      const { member, id } = await pendingOf(300_000n, "100000");
      for (const action of ["approve", "reject", "settle"]) {
        const res = await post(`/api/withdrawals/${id}/${action}`, member.cookie, { note: "libera pra mim" });
        expect(res.status).toBe(403);
      }
      // Nada aconteceu: continua pendente e sem lançamento.
      expect(await getLedgerBalance(handle.db, member.id, "silver")).toBe(300_000n);
      const staff = await actor(["member", "staff"]);
      expect((await get(`/api/withdrawals/${id}`, staff.cookie)).body.status).toBe("pending");
    });
  });

  describe("decisão da staff (AC#3, AC#4)", () => {
    it("aprovar debita no ledger e some da reserva", async () => {
      const { member, id } = await pendingOf(1_000_000n, "250000");
      const staff = await actor(["member", "staff"]);
      const res = await post(`/api/withdrawals/${id}/approve`, staff.cookie, { note: "conferido" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "approved", decidedByUserId: staff.id });
      expect(res.body.ledgerEntryId).not.toBeNull();
      expect(await getLedgerBalance(handle.db, member.id, "silver")).toBe(750_000n);
      expect(await getWithdrawalBalance(handle.db, member.id)).toMatchObject({ reserved: 0n, available: 750_000n });
    });

    it("recusar libera a reserva sem lançamento, e o motivo é obrigatório", async () => {
      const { member, id } = await pendingOf(1_000_000n, "900000");
      const staff = await actor(["member", "staff"]);
      expect((await post(`/api/withdrawals/${id}/reject`, staff.cookie, {})).status).toBe(400);
      expect((await post(`/api/withdrawals/${id}/reject`, staff.cookie, { note: "   " })).status).toBe(400);
      const res = await post(`/api/withdrawals/${id}/reject`, staff.cookie, { note: "valor errado" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "rejected", decisionNote: "valor errado", ledgerEntryId: null });
      expect(await getLedgerBalance(handle.db, member.id, "silver")).toBe(1_000_000n);
      expect(await getWithdrawalBalance(handle.db, member.id)).toMatchObject({ reserved: 0n, available: 1_000_000n });
    });

    it("liquidar exige nota e grava quem liquidou (Q11)", async () => {
      const { id } = await pendingOf(300_000n, "300000");
      const staff = await actor(["member", "staff"]);
      expect((await post(`/api/withdrawals/${id}/settle`, staff.cookie, {})).status).toBe(400);
      await post(`/api/withdrawals/${id}/approve`, staff.cookie, {});
      const res = await post(`/api/withdrawals/${id}/settle`, staff.cookie, { note: "transferido 21h" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "settled", settledByUserId: staff.id, settlementNote: "transferido 21h" });
      expect(res.body.settledAt).not.toBeNull();
    });

    it("409 PT-BR em transição fora da máquina", async () => {
      const { id } = await pendingOf(100_000n, "100000");
      const staff = await actor(["member", "staff"]);
      const early = await post(`/api/withdrawals/${id}/settle`, staff.cookie, { note: "pago" });
      expect(early.status).toBe(409);
      expect(early.body.message).toContain("aguardando aprovação");
      await post(`/api/withdrawals/${id}/reject`, staff.cookie, { note: "não" });
      const late = await post(`/api/withdrawals/${id}/approve`, staff.cookie, {});
      expect(late.status).toBe(409);
      expect(late.body.message).toContain("estado final");
    });

    it("a fila da staff mostra todo mundo e filtra por estado", async () => {
      const staff = await actor(["member", "staff"]);
      const { id } = await pendingOf(80_000n, "80000");
      await pendingOf(90_000n, "90000");
      await post(`/api/withdrawals/${id}/reject`, staff.cookie, { note: "não" });
      const pending = await get("/api/withdrawals?status=pending", staff.cookie);
      expect(pending.status).toBe(200);
      expect(pending.body.withdrawals.every((w: { status: string }) => w.status === "pending")).toBe(true);
      expect(pending.body.withdrawals.map((w: { id: string }) => w.id)).not.toContain(id);
      expect(pending.body.withdrawals[0].userNick).toBeTruthy();
      expect((await get("/api/withdrawals?status=nope", staff.cookie)).status).toBe(400);
    });
  });

  /** A fila da staff (TASK-032): o painel precisa do contexto de quem pediu para decidir. */
  describe("contexto da fila da staff (TASK-032)", () => {
    it("manda o saldo de cada dono que está na lista, e só desses", async () => {
      const staff = await actor(["member", "staff"]);
      const { member, id } = await pendingOf(1_000_000n, "400000");
      // Um membro que não tem saque nenhum não pode aparecer no bloco de saldos.
      const forasteiro = await actor(["member"], 5_000_000n);

      // Dois donos na mesma resposta: cada um com o seu saldo, sem um atropelar o outro.
      const { member: segundo } = await pendingOf(250_000n, "50000");

      const res = await get("/api/withdrawals?status=pending", staff.cookie);
      expect(res.status).toBe(200);
      expect(res.body.balances[member.id]).toEqual({ balance: "1000000", reserved: "400000", available: "600000" });
      expect(res.body.balances[segundo.id]).toEqual({ balance: "250000", reserved: "50000", available: "200000" });
      expect(res.body.balances[forasteiro.id]).toBeUndefined();
      expect(res.body.withdrawals.map((w: { id: string }) => w.id)).toContain(id);

      // Depois de aprovar, o débito já está no ledger e a reserva zera (Q25).
      expect((await post(`/api/withdrawals/${id}/approve`, staff.cookie)).status).toBe(200);
      const depois = await get("/api/withdrawals?status=approved", staff.cookie);
      expect(depois.body.balances[member.id]).toEqual({ balance: "600000", reserved: "0", available: "600000" });
    });

    it("membro comum recebe só o próprio saldo no bloco, nunca o de outro", async () => {
      const { member } = await pendingOf(700_000n, "200000");
      const outro = await pendingOf(900_000n, "300000");
      const res = await get("/api/withdrawals", member.cookie);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.balances)).toEqual([member.id]);
      expect(res.body.balances[outro.member.id]).toBeUndefined();
    });

    it("dois staff no mesmo saque: o segundo leva 409 e a decisão do primeiro fica de pé", async () => {
      const a = await actor(["member", "staff"]);
      const b = await actor(["member", "staff"]);
      const { id } = await pendingOf(500_000n, "500000");

      expect((await post(`/api/withdrawals/${id}/approve`, a.cookie)).status).toBe(200);
      const segundo = await post(`/api/withdrawals/${id}/reject`, b.cookie, { note: "cheguei depois" });
      expect(segundo.status).toBe(409);
      expect(segundo.body.message).toContain("aprovado");

      const atual = await get(`/api/withdrawals/${id}`, b.cookie);
      expect(atual.body.status).toBe("approved");
      expect(atual.body.decidedByUserId).toBe(a.id);
      expect(atual.body.decisionNote).toBeNull();
    });
  });

  /** Timeline (TASK-078): cada passo do saque publica depois do commit; recusa não publica. */
  describe("timeline do saque (TASK-078)", () => {
    it("pedido, aprovação e entrega publicam ator, alvo, prata por inteiro e o ID do saque", async () => {
      timeline.clear();
      const { member, id } = await pendingOf(2_000_000n, "1234567");
      const staff = await actor(["member", "staff"]);
      expect(timeline.only("economy.withdrawal_requested")).toMatchObject({
        actor: { kind: "user", userId: member.id, discordId: member.discordId },
        amounts: [{ value: 1_234_567n, currency: "silver" }],
        recordId: id,
      });
      expect(timeline.only("economy.withdrawal_requested").target).toBeUndefined();

      await post(`/api/withdrawals/${id}/approve`, staff.cookie, { note: "conferido" }).expect(200);
      expect(timeline.only("economy.withdrawal_approved")).toMatchObject({
        actor: { kind: "user", userId: staff.id, discordId: staff.discordId },
        target: { id: member.id, discordId: member.discordId },
        amounts: [{ value: 1_234_567n, currency: "silver" }],
        recordId: id,
        details: [{ name: "Nota", value: "conferido" }],
      });

      await post(`/api/withdrawals/${id}/settle`, staff.cookie, { note: "transferido 21h" }).expect(200);
      expect(timeline.only("economy.withdrawal_settled")).toMatchObject({
        actor: { kind: "user", userId: staff.id },
        target: { id: member.id },
        amounts: [{ value: 1_234_567n, currency: "silver" }],
        recordId: id,
        details: [{ name: "Nota", value: "transferido 21h" }],
      });
      expect(timeline.actions()).toEqual(["economy.withdrawal_requested", "economy.withdrawal_approved", "economy.withdrawal_settled"]);
    });

    it("recusa da staff publica com o motivo", async () => {
      const { member, id } = await pendingOf(500_000n, "500000");
      const staff = await actor(["member", "staff"]);
      timeline.clear();
      await post(`/api/withdrawals/${id}/reject`, staff.cookie, { note: "valor errado" }).expect(200);
      expect(timeline.only("economy.withdrawal_rejected")).toMatchObject({
        actor: { kind: "user", userId: staff.id },
        target: { id: member.id },
        amounts: [{ value: 500_000n, currency: "silver" }],
        recordId: id,
        details: [{ name: "Motivo", value: "valor errado" }],
      });
    });

    it("operação recusada não publica nada", async () => {
      const { member, id } = await pendingOf(100_000n, "100000");
      const staff = await actor(["member", "staff"]);
      timeline.clear();
      await post("/api/me/withdrawals", member.cookie, { amount: "1" }).expect(409);
      await post(`/api/withdrawals/${id}/settle`, staff.cookie, { note: "pago" }).expect(409);
      await post(`/api/withdrawals/${id}/reject`, staff.cookie, {}).expect(400);
      await post(`/api/withdrawals/${id}/approve`, member.cookie, {}).expect(403);
      await post(`/api/withdrawals/${id}/approve`, staff.cookie, {}).expect(200);
      timeline.clear();
      await post(`/api/withdrawals/${id}/approve`, staff.cookie, {}).expect(409);
      expect(timeline.entries).toEqual([]);
    });
  });

  describe("staff abre saque para um membro (TASK-083, SS1–SS4)", () => {
    it("staff abre um pending com motivo e ele aparece na fila marcado como aberto pela staff (AC#1, AC#2)", async () => {
      const member = await actor(["member"], 1_000_000n);
      const staff = await actor(["member", "staff"]);
      const res = await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "400000", reason: "pediu no Discord" });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ userId: member.id, amount: "400000", status: "pending", openedByUserId: staff.id, requestNote: "pediu no Discord" });
      // Reserva o saldo como qualquer outro pending, sem lançar nada no ledger.
      const balance = await getWithdrawalBalance(handle.db, member.id);
      expect(balance).toMatchObject({ balance: 1_000_000n, reserved: 400_000n, available: 600_000n });
      const queue = await get("/api/withdrawals?status=pending", staff.cookie).expect(200);
      expect((queue.body as { withdrawals: { id: string; openedByUserId: string | null }[] }).withdrawals.find((w) => w.id === (res.body as { id: string }).id)).toMatchObject({
        openedByUserId: staff.id,
      });
    });

    it("admin também abre (AC#1)", async () => {
      const member = await actor(["member"], 50_000n);
      const admin = await actor(["member", "admin"]);
      await post("/api/withdrawals", admin.cookie, { userId: member.id, amount: "50000", reason: "pediu no jogo" }).expect(201);
    });

    it("motivo é obrigatório (SS4)", async () => {
      const member = await actor(["member"], 50_000n);
      const staff = await actor(["member", "staff"]);
      await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "1000" }).expect(400);
      await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "1000", reason: "   " }).expect(400);
    });

    it("valor acima do disponível é recusado pela mesma conta do saque normal (AC#3)", async () => {
      const member = await actor(["member"], 300_000n);
      const staff = await actor(["member", "staff"]);
      // O próprio membro já reservou 200k: sobram 100k, e a conta da staff enxerga a mesma coisa.
      await post("/api/me/withdrawals", member.cookie, { amount: "200000" }).expect(201);
      const res = await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "150000", reason: "pediu no Discord" });
      expect(res.status).toBe(409);
      expect((res.body as { message: string }).message).toContain("100.000");
      await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "100000", reason: "pediu no Discord" }).expect(201);
    });

    it("com 'já paguei no jogo' o saque nasce liquidado, com quem marcou, e não entra na fila (AC#4)", async () => {
      const member = await actor(["member"], 900_000n);
      const staff = await actor(["member", "staff"]);
      const res = await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "900000", reason: "entreguei em Martlock", paidInGame: true });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: "settled", settledByUserId: staff.id, decidedByUserId: staff.id, openedByUserId: staff.id });
      expect((res.body as { ledgerEntryId: string | null }).ledgerEntryId).toBeTruthy();
      // O débito entrou no ledger na mesma transação: saldo zerado e nada reservado.
      expect(await getLedgerBalance(handle.db, member.id, "silver")).toBe(0n);
      expect(await getWithdrawalBalance(handle.db, member.id)).toMatchObject({ balance: 0n, reserved: 0n, available: 0n });
      const queue = await get("/api/withdrawals?status=pending", staff.cookie).expect(200);
      expect((queue.body as { withdrawals: { id: string }[] }).withdrawals.map((w) => w.id)).not.toContain((res.body as { id: string }).id);
    });

    it("membro comum não abre saque para ninguém, nem pela API (AC#5)", async () => {
      const member = await actor(["member"], 500_000n);
      const outro = await actor(["member"], 500_000n);
      await post("/api/withdrawals", member.cookie, { userId: outro.id, amount: "1000", reason: "quero" }).expect(403);
      // Nem para si mesmo por esta rota: o caminho do próprio membro é /me/withdrawals.
      await post("/api/withdrawals", member.cookie, { userId: member.id, amount: "1000", reason: "quero" }).expect(403);
      await post("/api/withdrawals", null, { userId: outro.id, amount: "1000", reason: "quero" }).expect(401);
      expect(await getWithdrawalBalance(handle.db, outro.id)).toMatchObject({ reserved: 0n });
    });

    it("publica na timeline com quem abriu, o alvo, o valor e o motivo (AC#7)", async () => {
      const member = await actor(["member"], 700_000n);
      const staff = await actor(["member", "staff"]);
      timeline.clear();
      const res = await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "300000", reason: "pediu no Discord" }).expect(201);
      expect(timeline.only("economy.withdrawal_opened_by_staff")).toMatchObject({
        actor: { kind: "user", userId: staff.id },
        target: { id: member.id },
        amounts: [{ value: 300_000n, currency: "silver" }],
        recordId: (res.body as { id: string }).id,
        details: [{ name: "Motivo", value: "pediu no Discord" }],
      });

      timeline.clear();
      const pago = await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "400000", reason: "entreguei em Martlock", paidInGame: true }).expect(201);
      expect(timeline.only("economy.withdrawal_opened_paid_in_game")).toMatchObject({
        actor: { kind: "user", userId: staff.id },
        target: { id: member.id },
        amounts: [{ value: 400_000n, currency: "silver" }],
        recordId: (pago.body as { id: string }).id,
        details: [{ name: "Motivo", value: "entreguei em Martlock" }],
      });

      timeline.clear();
      await post("/api/withdrawals", staff.cookie, { userId: member.id, amount: "999999999", reason: "não cabe" }).expect(409);
      expect(timeline.entries).toEqual([]);
    });
  });

  describe("ninguém aprova nem paga o próprio saque, exceto admin (SS7, TASK-116)", () => {
    const OWN_APPROVE = "Outra pessoa da staff precisa aprovar este saque: ninguém aprova o próprio saque, exceto admin.";
    const OWN_SETTLE = "Outra pessoa da staff precisa pagar este saque: ninguém marca como pago o próprio saque, exceto admin.";
    const OWN_PAID = "Outra pessoa da staff precisa registrar o pagamento deste saque: ninguém registra como pago um saque para si mesmo, exceto admin.";

    /** Pede o próprio saque pelo painel: nasce pending, reservando o saldo, e fica na fila. */
    async function ownPending(roles: Role[], silver = 500_000n) {
      const me = await actor(roles, silver);
      const res = await post("/api/me/withdrawals", me.cookie, { amount: "200000" }).expect(201);
      return { me, id: (res.body as { withdrawals: { id: string }[] }).withdrawals[0]!.id };
    }

    const statusOf = async (id: string, cookie: string) => (await get(`/api/withdrawals/${id}`, cookie).expect(200)).body as { status: string };

    it("staff não aprova o próprio pedido: 403 com a frase, nada lançado, saque segue pendente e nada na timeline", async () => {
      const { me, id } = await ownPending(["member", "staff"]);
      timeline.clear();
      const res = await post(`/api/withdrawals/${id}/approve`, me.cookie, {}).expect(403);
      expect(res.body).toMatchObject({ message: OWN_APPROVE, statusCode: 403 });
      expect(await statusOf(id, me.cookie)).toMatchObject({ status: "pending" });
      expect(await getLedgerBalance(handle.db, me.id, "silver")).toBe(500_000n);
      expect(await getWithdrawalBalance(handle.db, me.id)).toMatchObject({ balance: 500_000n, reserved: 200_000n, available: 300_000n });
      expect(timeline.entries).toEqual([]);
    });

    it("staff não paga o próprio saque já aprovado por outra pessoa: 403, sem liquidar e sem lançamento novo", async () => {
      const { me, id } = await ownPending(["member", "staff"]);
      const other = await actor(["member", "staff"]);
      await post(`/api/withdrawals/${id}/approve`, other.cookie, {}).expect(200);
      timeline.clear();
      const res = await post(`/api/withdrawals/${id}/settle`, me.cookie, { note: "paguei no jogo" }).expect(403);
      expect(res.body).toMatchObject({ message: OWN_SETTLE });
      expect(await statusOf(id, me.cookie)).toMatchObject({ status: "approved" });
      expect(await getLedgerBalance(handle.db, me.id, "silver")).toBe(300_000n);
      expect(timeline.entries).toEqual([]);
    });

    it("staff não abre para si um saque 'já paguei no jogo': 403, nenhum saque criado e nada publicado", async () => {
      const me = await actor(["member", "staff"], 900_000n);
      timeline.clear();
      const res = await post("/api/withdrawals", me.cookie, { userId: me.id, amount: "900000", reason: "entreguei em Martlock", paidInGame: true }).expect(403);
      expect(res.body).toMatchObject({ message: OWN_PAID });
      expect((await get("/api/me/withdrawals", me.cookie).expect(200)).body.withdrawals).toEqual([]);
      expect(await getLedgerBalance(handle.db, me.id, "silver")).toBe(900_000n);
      expect(timeline.entries).toEqual([]);
    });

    it("staff abre para si sem 'já paguei': 201, nasce pending e fica na fila", async () => {
      const me = await actor(["member", "staff"], 500_000n);
      const res = await post("/api/withdrawals", me.cookie, { userId: me.id, amount: "100000", reason: "pediu no jogo" }).expect(201);
      expect(res.body).toMatchObject({ status: "pending", openedByUserId: me.id, requestNote: "pediu no jogo" });
    });

    it("staff pede e recusa o próprio saque: 201 e 200 continuam livres", async () => {
      const { me, id } = await ownPending(["member", "staff"]);
      const res = await post(`/api/withdrawals/${id}/reject`, me.cookie, { note: "mudei de ideia" }).expect(200);
      expect(res.body).toMatchObject({ status: "rejected", decidedByUserId: me.id });
    });

    it("staff aprova o pedido de outra pessoa da staff, e a outra paga", async () => {
      const { id } = await ownPending(["member", "staff"]);
      const other = await actor(["member", "staff"]);
      timeline.clear();
      await post(`/api/withdrawals/${id}/approve`, other.cookie, {}).expect(200);
      expect(timeline.only("economy.withdrawal_approved")).toMatchObject({ actor: { kind: "user", userId: other.id } });
      await post(`/api/withdrawals/${id}/settle`, other.cookie, { note: "transferi" }).expect(200);
    });

    it("admin aprova e paga o próprio saque, e abre para si já pago, com a timeline registrando quem", async () => {
      const { me, id } = await ownPending(["member", "admin"]);
      timeline.clear();
      await post(`/api/withdrawals/${id}/approve`, me.cookie, {}).expect(200);
      expect(timeline.only("economy.withdrawal_approved")).toMatchObject({ actor: { kind: "user", userId: me.id } });
      // Dono e ator são a mesma pessoa: a timeline não repete o alvo.
      expect(timeline.only("economy.withdrawal_approved").target).toBeUndefined();
      await post(`/api/withdrawals/${id}/settle`, me.cookie, { note: "transferi agora" }).expect(200);
      expect(timeline.only("economy.withdrawal_settled")).toMatchObject({ actor: { kind: "user", userId: me.id } });
      await post("/api/withdrawals", me.cookie, { userId: me.id, amount: "100000", reason: "paguei", paidInGame: true }).expect(201);
    });

    it("papel lido no banco, não na sessão: admin que perdeu o papel no meio leva 403; staff que virou admin passa", async () => {
      const demoted = await ownPending(["member", "staff", "admin"]);
      // O cookie continua válido e a sessão antiga diria admin: o papel já foi tirado no banco.
      await revokeRole(handle.db, demoted.me.id, "admin");
      await post(`/api/withdrawals/${demoted.id}/approve`, demoted.me.cookie, {}).expect(403);
      expect(await statusOf(demoted.id, demoted.me.cookie)).toMatchObject({ status: "pending" });

      const promoted = await ownPending(["member", "staff"]);
      await grantRole(handle.db, promoted.me.id, "admin");
      await post(`/api/withdrawals/${promoted.id}/approve`, promoted.me.cookie, {}).expect(200);
    });

    it("ordem das recusas: saque inexistente e transição inválida respondem como antes (404 e 409)", async () => {
      const { me, id } = await ownPending(["member", "staff"]);
      await post(`/api/withdrawals/00000000-0000-4000-8000-000000000000/approve`, me.cookie, {}).expect(404);
      const other = await actor(["member", "staff"]);
      await post(`/api/withdrawals/${id}/approve`, other.cookie, {}).expect(200);
      const again = await post(`/api/withdrawals/${id}/approve`, me.cookie, {}).expect(409);
      expect(again.body.message).toContain("aprovado");
    });
  });
});
