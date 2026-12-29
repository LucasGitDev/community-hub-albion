import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { banUser, createDb, createSession, findUserIdByDiscordId, grantRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { formatAmount, formatBrasilia, ledgerEntryLabel, LEDGER_ENTRY_KIND_LABELS, type LedgerEntryDto } from "@albion-hub/shared";
import { MessageFlags } from "discord.js";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { parseEnv } from "../config/env.js";
import { SALDO_REPLIES, type SaldoEmbed } from "../domain/saldo-command.js";
import { LedgerService } from "../economy/ledger.service.js";
import { WithdrawalService } from "../economy/withdrawal.service.js";
import { SaldoCommand, type SaldoCommandInteraction } from "./saldo.command.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do /saldo não podem ser pulados");

const GUILD = "123456789012345678";
const PUBLIC_URL = "http://localhost:3000";

/** Interação falsa: guarda o que o comando respondeu, com as flags. */
function fakeInteraction(discordId: string, guildId: string | null = GUILD) {
  const interaction = {
    guildId,
    user: { id: discordId },
    reply: vi.fn(async (_o: { content: string; flags: MessageFlags.Ephemeral }) => undefined),
    deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
    editReply: vi.fn(async (_o: { content?: string; embeds?: SaldoEmbed[]; allowedMentions: { parse: [] } }) => undefined),
  } satisfies SaldoCommandInteraction & Record<string, unknown>;
  return interaction;
}

/** Último `editReply` da interação: o embed (quando há) e o texto. */
const lastEdit = (interaction: ReturnType<typeof fakeInteraction>) => interaction.editReply.mock.calls.at(-1)![0];
/** Embed da última resposta: falha o teste se a resposta veio sem embed. */
function embedOf(interaction: ReturnType<typeof fakeInteraction>): SaldoEmbed {
  const embed = lastEdit(interaction).embeds?.[0];
  if (!embed) throw new Error("resposta sem embed");
  return embed;
}
const fieldOf = (embed: SaldoEmbed, name: string) => embed.fields.find((f) => f.name === name)?.value;

describe.skipIf(!baseUrl)("/saldo (TASK-107, Postgres real + interação falsa)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let command: SaldoCommand;
  let withdrawals: WithdrawalService;
  let ledger: LedgerService;
  let staffId: string;
  let seq = 0;
  const nextDiscordId = () => `71000000000000${String(++seq).padStart(4, "0")}`;

  /** Membro com conta e papel member, e a sessão do painel dele (para comparar com a API da carteira). */
  async function member(): Promise<{ discordId: string; userId: string; token: string }> {
    const discordId = nextDiscordId();
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `m${discordId.slice(-4)}` });
    await grantRole(handle.db, user.id, "member");
    const { token } = await createSession(handle.db, user.id, new Date(Date.now() + 3_600_000));
    return { discordId, userId: user.id, token };
  }

  /** Lê a carteira pela mesma API que o painel usa: a referência dos números que o comando mostra. */
  async function panel(token: string) {
    const wallet = await request(app.getHttpServer()).get("/api/me/withdrawals").set("Cookie", `ah_session=${token}`);
    const extrato = await request(app.getHttpServer()).get("/api/me/ledger?currency=all&limit=5").set("Cookie", `ah_session=${token}`);
    expect(wallet.status).toBe(200);
    expect(extrato.status).toBe(200);
    return { wallet: wallet.body as { balance: { reserved: string; available: string }; balances: { silver: string; buffunfa: string } }, extrato: extrato.body as { entries: LedgerEntryDto[] } };
  }

  /** Roda o comando para um Discord id e devolve a interação com a resposta. */
  async function saldoOf(discordId: string, guildId: string | null = GUILD) {
    const interaction = fakeInteraction(discordId, guildId);
    await command.onSaldo([interaction]);
    return interaction;
  }

  /** Confere cada número do embed contra a API da carteira (a mesma conta que a tela Carteira mostra). */
  async function expectSameNumbers(token: string, embed: SaldoEmbed) {
    const { wallet } = await panel(token);
    expect(fieldOf(embed, "Prata disponível")).toBe(formatAmount(BigInt(wallet.balance.available), "silver"));
    expect(fieldOf(embed, "Prata reservada em saque")).toBe(formatAmount(BigInt(wallet.balance.reserved), "silver"));
    expect(fieldOf(embed, "Buffunfa")).toBe(formatAmount(BigInt(wallet.balances.buffunfa), "buffunfa"));
  }

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_saldo`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: GUILD,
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false })] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    withdrawals = app.get(WithdrawalService);
    ledger = app.get(LedgerService);
    const staff = await upsertUserByDiscordId(handle.db, { discordId: "709999999999999999", discordUsername: "staff" });
    await grantRole(handle.db, staff.id, "admin");
    staffId = staff.id;
    command = new SaldoCommand(withdrawals, ledger, handle, GUILD, PUBLIC_URL);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("metadado: /saldo não tem opção nenhuma, então não há como pedir o saldo de outra pessoa (AC#2)", () => {
    expect(Reflect.getMetadata("necord:options_meta", SaldoCommand.prototype.onSaldo)).toBeUndefined();
  });

  it("saque aberto: prata reservada e disponível batem com a API da carteira (AC#1)", async () => {
    const a = await member();
    await ledger.record({ userId: a.userId, amount: 10_000n, currency: "silver", kind: "adjustment", memo: "teste" });
    const req = await withdrawals.request(a.userId, 3_000n);
    expect(req.ok).toBe(true);
    const interaction = await saldoOf(a.discordId);
    const embed = embedOf(interaction);
    expect(fieldOf(embed, "Prata disponível")).toBe("7.000");
    expect(fieldOf(embed, "Prata reservada em saque")).toBe("3.000");
    await expectSameNumbers(a.token, embed);
  });

  it("saque pago: depois de aprovado e liquidado, a reserva some e o disponível bate com a API (AC#1)", async () => {
    const b = await member();
    await ledger.record({ userId: b.userId, amount: 5_000n, currency: "silver", kind: "adjustment", memo: "teste" });
    const req = await withdrawals.request(b.userId, 2_000n);
    if (!req.ok) throw new Error("pedido recusado no teste");
    expect((await withdrawals.approve(req.withdrawal.id, { actorUserId: staffId })).ok).toBe(true);
    expect((await withdrawals.settle(req.withdrawal.id, { actorUserId: staffId, note: "pago no jogo" })).ok).toBe(true);
    const interaction = await saldoOf(b.discordId);
    const embed = embedOf(interaction);
    expect(fieldOf(embed, "Prata reservada em saque")).toBe("0");
    expect(fieldOf(embed, "Prata disponível")).toBe("3.000");
    await expectSameNumbers(b.token, embed);
    // O extrato da resposta tem o débito do saque, com o rótulo do painel.
    expect(fieldOf(embed, "Últimos lançamentos")).toContain(ledgerEntryLabel({ kind: "withdrawal", referenceType: null, referenceId: null }));
  });

  it("estorno: a prata estornada sai do saldo e a linha de estorno aparece com o rótulo do painel (AC#1)", async () => {
    const c = await member();
    const credit = await ledger.record({ userId: c.userId, amount: 4_000n, currency: "silver", kind: "adjustment", memo: "teste" });
    expect((await ledger.reverse(credit.id, { reason: "crédito em duplicidade", actorUserId: staffId })).ok).toBe(true);
    const interaction = await saldoOf(c.discordId);
    const embed = embedOf(interaction);
    expect(fieldOf(embed, "Prata disponível")).toBe("0");
    await expectSameNumbers(c.token, embed);
    expect(fieldOf(embed, "Últimos lançamentos")).toContain(LEDGER_ENTRY_KIND_LABELS.reversal);
  });

  it("Buffunfa negativa: o número negativo é o mesmo da API e vai com sinal (AC#1)", async () => {
    const d = await member();
    await ledger.record({ userId: d.userId, amount: 1_000n, currency: "silver", kind: "adjustment", memo: "teste" });
    await ledger.record({ userId: d.userId, amount: -340n, currency: "buffunfa", kind: "adjustment", memo: "teste" });
    const interaction = await saldoOf(d.discordId);
    const embed = embedOf(interaction);
    expect(fieldOf(embed, "Buffunfa")).toBe("-340 BUF");
    await expectSameNumbers(d.token, embed);
    expect(fieldOf(embed, "Últimos lançamentos")).toContain("-340 BUF");
  });

  it("mostra no máximo cinco lançamentos, do mais novo ao mais antigo, com a data e o valor que a API devolve (AC#1)", async () => {
    const e = await member();
    for (let i = 1; i <= 7; i++) await ledger.record({ userId: e.userId, amount: BigInt(i) * 100n, currency: "silver", kind: "adjustment", memo: "teste" });
    const interaction = await saldoOf(e.discordId);
    const embed = embedOf(interaction);
    const lines = fieldOf(embed, "Últimos lançamentos")!.split("\n");
    const { extrato } = await panel(e.token);
    expect(lines).toHaveLength(5);
    expect(lines).toEqual(
      extrato.entries.map((row) => {
        const amount = BigInt(row.amount);
        const sign = amount > 0n ? "+" : "";
        return `${formatBrasilia(new Date(row.createdAt))} · ${ledgerEntryLabel(row)} · ${sign}${formatAmount(amount, "silver")}`;
      }),
    );
    expect(lines[0]).toContain("+700");
  });

  it("só o próprio saldo: dois membros recebem números diferentes e nenhum comando aceita outro alvo (AC#2)", async () => {
    const f = await member();
    const g = await member();
    await ledger.record({ userId: f.userId, amount: 111n, currency: "silver", kind: "adjustment", memo: "teste" });
    await ledger.record({ userId: g.userId, amount: 222n, currency: "silver", kind: "adjustment", memo: "teste" });
    const forF = embedOf(await saldoOf(f.discordId));
    const forG = embedOf(await saldoOf(g.discordId));
    expect(fieldOf(forF, "Prata disponível")).toBe("111");
    expect(fieldOf(forG, "Prata disponível")).toBe("222");
  });

  it("sem lançamento: uma frase no lugar da lista, e os números zerados (AC#1)", async () => {
    const h = await member();
    const interaction = await saldoOf(h.discordId);
    const embed = embedOf(interaction);
    expect(fieldOf(embed, "Últimos lançamentos")).toBe(SALDO_REPLIES.noEntries);
    await expectSameNumbers(h.token, embed);
  });

  it("resposta efêmera: o adiamento é efêmero e a resposta sai só por edição, nunca no canal (AC#2)", async () => {
    const i = await member();
    const interaction = await saldoOf(i.discordId);
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(lastEdit(interaction).allowedMentions).toEqual({ parse: [] });
  });

  it("consulta antes do banco: o adiamento efêmero vem antes de qualquer leitura; falha do banco vira frase efêmera e log (AC#2)", async () => {
    const broken = new SaldoCommand(withdrawals, ledger, { db: new Proxy({}, { get: () => { throw new Error("db down"); } }) } as never, GUILD, PUBLIC_URL);
    const log = vi.spyOn((broken as unknown as { logger: { error: (m: string) => void } }).logger, "error").mockImplementation(() => {});
    const interaction = fakeInteraction("710000000000009999");
    await broken.onSaldo([interaction]);
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(lastEdit(interaction)).toEqual({ content: SALDO_REPLIES.failed, allowedMentions: { parse: [] } });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("db down"));
  });

  it("fora da guild configurada: recusa efêmera sem adiar nem tocar o banco (AC#2)", async () => {
    const interaction = await saldoOf("710000000000008888", "999999999999999999");
    expect(interaction.reply).toHaveBeenCalledWith({ content: SALDO_REPLIES.wrongGuild, flags: MessageFlags.Ephemeral });
    expect(interaction.deferReply).not.toHaveBeenCalled();
  });

  it("sem conta: orienta a usar o /registrar e não cria conta (AC#3)", async () => {
    const discordId = "710000000000007777";
    const interaction = await saldoOf(discordId);
    expect(lastEdit(interaction)).toEqual({ content: SALDO_REPLIES.unregistered, allowedMentions: { parse: [] } });
    expect(lastEdit(interaction).content).toContain("/registrar");
    expect(await findUserIdByDiscordId(handle.db, discordId)).toBeNull();
  });

  it("banido: recebe o texto de banimento e nenhum número (AC#3)", async () => {
    const j = await member();
    await ledger.record({ userId: j.userId, amount: 500n, currency: "silver", kind: "adjustment", memo: "teste" });
    expect((await banUser(handle.db, { userId: j.userId, actorId: staffId, reason: "teste de banimento" })).ok).toBe(true);
    const interaction = await saldoOf(j.discordId);
    expect(lastEdit(interaction)).toEqual({ content: BOT_BANNED_REPLY, allowedMentions: { parse: [] } });
    expect(lastEdit(interaction).embeds).toBeUndefined();
  });
});
