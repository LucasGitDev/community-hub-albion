import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, createSession, getLedgerBalance, getReferrerOf, grantRole, requestNick, runMigrations, schema, setGameNick, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { REFERRAL_BONUS, REFERRAL_MONTHLY_REWARD_CAP } from "@albion-hub/shared";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule, configureApp } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { ALBION_PLAYER_LOOKUP } from "./albion-lookup.token.js";
import { NickDecisionService } from "./nick-decision.service.js";
import { ReferralService } from "./referral.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes da indicação não podem ser pulados");

const GUILD = "123456789012345678";
const PUBLIC_URL = "http://localhost:3000";
const fakeAlbion = { lookup: () => Promise.resolve({ status: "unavailable" as const, region: "americas" as const, checkedAt: new Date().toISOString() }) };

/**
 * Serviço interno da indicação (TASK-074): é ele que bot e painel chamam, e é aqui que as recusas
 * úteis e o momento do pagamento são provados. O pagamento no instante da **aprovação do nick** passa
 * pelo caminho de verdade — `NickDecisionService.approve` —, não por uma chamada direta ao settle.
 */
describe.skipIf(!baseUrl)("Indicação: serviço e rota da staff (TASK-074, Postgres real)", () => {
  let app: INestApplication;
  let handle: DbHandle;
  let referrals: ReferralService;
  let decisions: NickDecisionService;
  let seq = 0;
  const timeline = new FakeTimelinePublisher();

  const newUser = async (nick: string | null) => {
    const n = ++seq;
    const discordId = `7420000000000000${String(n).padStart(2, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `svc${n}` });
    await grantRole(handle.db, user.id, "member");
    if (nick) await setGameNick(handle.db, user.id, nick);
    return { id: user.id, discordId, nick };
  };

  const buffunfa = (id: string) => getLedgerBalance(handle.db, id, "buffunfa");

  /**
   * Pedido + aprovação: é a aprovação que libera o dinheiro (F11). O pedido vai direto ao repositório porque o
   * registro agora exige quem indicou (TASK-123): estes testes medem o pagamento, não a porta do registro.
   */
  const approveNickFor = async (userId: string, nick: string, staffId: string) => {
    const { request } = await requestNick(handle.db, userId, nick);
    const decided = await decisions.approve(request.id, staffId);
    if (!decided.ok) throw new Error(decided.reason);
  };

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_referral`;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: false, timeline })] })
      .overrideProvider(ALBION_PLAYER_LOOKUP)
      .useValue(fakeAlbion)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, "127.0.0.1");
    referrals = app.get(ReferralService);
    decisions = app.get(NickDecisionService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("recusa autoindicação, com mensagem que diz o que fazer (AC#4)", async () => {
    const solo = await newUser("Solo074");
    expect(await referrals.declare(solo.id, "solo074")).toEqual({ kind: "self" });
    expect(await buffunfa(solo.id)).toBe(0n);
  });

  it("recusa indicar quem não tem conta no painel, dizendo como resolver (AC#5)", async () => {
    const quem = await newUser("QuemDeclara");
    expect(await referrals.declare(quem.id, "NickSemConta")).toEqual({ kind: "referrer_invalid", name: null });
  });

  describe("pelo @ do membro (TASK-075)", () => {
    it("declara pelo ID do Discord que o seletor de membros entrega", async () => {
      const referrer = await newUser("IndPeloArroba");
      const referred = await newUser("IndicadoPorArroba");
      expect(await referrals.declareByDiscordId(referred.id, referrer.discordId, "Ind no Discord")).toMatchObject({
        kind: "declared",
        referrerNick: "IndPeloArroba",
      });
    });

    it("quem existe no Discord mas nunca entrou no painel é recusado pelo nome que o Discord mostrou", async () => {
      const referred = await newUser("IndicadoDeFantasma");
      expect(await referrals.declareByDiscordId(referred.id, "999999999999999999", "Fulano")).toEqual({ kind: "referrer_invalid", name: "Fulano" });
    });

    // TASK-123, AC#2: banido, quem saiu e quem nunca aprovou nick recebem a mesma recusa, sem dizer qual é o caso.
    it("banido, quem saiu e sem nick aprovado são recusados pelo @ com a mesma frase", async () => {
      const referred = await newUser("IndicadoPeloArrobaInvalido");
      const banido = await newUser("BanidoPeloArroba");
      await handle.db.update(schema.users).set({ bannedAt: new Date(), banReason: "teste" }).where(eq(schema.users.id, banido.id));
      const saiu = await newUser("SaiuPeloArroba");
      await handle.db.update(schema.users).set({ leftGuildAt: new Date() }).where(eq(schema.users.id, saiu.id));
      const semNick = await upsertUserByDiscordId(handle.db, { discordId: "742000000000009999", discordUsername: "semnick" });
      const outcomes = [
        await referrals.declareByDiscordId(referred.id, banido.discordId, "Banido"),
        await referrals.declareByDiscordId(referred.id, saiu.discordId, "Saiu"),
        await referrals.declareByDiscordId(referred.id, semNick.discordId, "Sem nick"),
      ];
      expect(outcomes.map((o) => o.kind)).toEqual(["referrer_invalid", "referrer_invalid", "referrer_invalid"]);
      expect(outcomes.map((o) => (o.kind === "referrer_invalid" ? o.name : null))).toEqual(["Banido", "Saiu", "Sem nick"]);
      expect(await getReferrerOf(handle.db, referred.id)).toBeNull();
    });

    it("autoindicação pelo @ continua recusada", async () => {
      const quem = await newUser("ArrobaEuMesmo");
      expect(await referrals.declareByDiscordId(quem.id, quem.discordId, "eu")).toEqual({ kind: "self" });
    });

    it("quem já declarou não troca de indicador pelo @", async () => {
      const primeiro = await newUser("PrimeiroArroba");
      const segundo = await newUser("SegundoArroba");
      const referred = await newUser("IndicadoArrobaDuasVezes");
      await referrals.declareByDiscordId(referred.id, primeiro.discordId, "primeiro");
      expect(await referrals.declareByDiscordId(referred.id, segundo.discordId, "segundo")).toEqual({ kind: "already_declared", referrerNick: "PrimeiroArroba" });
    });
  });

  it("recusa nick inválido antes de tocar no banco", async () => {
    const quem = await newUser("NickInvalido");
    expect(await referrals.declare(quem.id, "ab")).toMatchObject({ kind: "invalid" });
  });

  it("declara uma vez só: a segunda tentativa devolve o que já está gravado (AC#3)", async () => {
    await newUser("PrimeiroInd");
    const outro = await newUser("OutroInd");
    const indicado = await newUser("IndicadoUmaVez");

    expect(await referrals.declare(indicado.id, "primeiroind")).toMatchObject({ kind: "declared", referrerNick: "PrimeiroInd" });
    expect(await referrals.declare(indicado.id, "OutroInd")).toEqual({ kind: "already_declared", referrerNick: "PrimeiroInd" });
    // A segunda tentativa não move dinheiro nenhum: quem ficou de fora continua zerado.
    expect(await buffunfa(outro.id)).toBe(0n);
  });

  it("declaração retroativa de quem já tem nick aprovado paga na hora (AC#6)", async () => {
    const referrer = await newUser("IndRetroativo");
    const referred = await newUser("IndicadoRetro");

    const outcome = await referrals.declare(referred.id, "indretroativo");

    expect(outcome).toMatchObject({ kind: "declared", reward: { kind: "paid" } });
    expect(await buffunfa(referrer.id)).toBe(REFERRAL_BONUS.referrer);
    expect(await buffunfa(referred.id)).toBe(REFERRAL_BONUS.referred);
  });

  it("declarar antes do nick não paga; a aprovação da staff é que paga (AC#6)", async () => {
    const staff = await newUser("StaffQueAprova");
    const referrer = await newUser("IndAntesDoNick");
    const referred = await newUser(null);

    expect(await referrals.declare(referred.id, "indantesdonick")).toMatchObject({ kind: "declared", reward: { kind: "pending" } });
    expect(await buffunfa(referrer.id)).toBe(0n);

    await approveNickFor(referred.id, "AprovadoDepois", staff.id);

    // O hook da decisão roda antes de `approve` voltar: quando a staff clica, o dinheiro já saiu.
    expect(await buffunfa(referrer.id)).toBe(REFERRAL_BONUS.referrer);
    expect(await buffunfa(referred.id)).toBe(REFERRAL_BONUS.referred);
  });

  it("aprovar o nick duas vezes não paga duas vezes", async () => {
    const staff = await newUser("StaffDobrada");
    const referrer = await newUser("IndDobrada");
    const referred = await newUser(null);
    await referrals.declare(referred.id, "inddobrada");

    await approveNickFor(referred.id, "PrimeiraAprov", staff.id);
    // Troca de nick aprovada depois: é o mesmo hook de novo, e a indicação já foi liquidada.
    await approveNickFor(referred.id, "SegundaAprov", staff.id);

    expect(await buffunfa(referrer.id)).toBe(REFERRAL_BONUS.referrer);
    expect(await buffunfa(referred.id)).toBe(REFERRAL_BONUS.referred);
  });

  it("estourado o teto do mês, o indicador não recebe e o indicado recebe (AC#7)", async () => {
    const referrer = await newUser("IndNoTeto");
    for (let i = 0; i < REFERRAL_MONTHLY_REWARD_CAP; i += 1) {
      const referred = await newUser(`TetoCheio${i}`);
      expect(await referrals.declare(referred.id, "indnoteto")).toMatchObject({ reward: { kind: "paid" } });
    }
    const excedente = await newUser("TetoExcedente");

    const outcome = await referrals.declare(excedente.id, "indnoteto");

    expect(outcome).toMatchObject({ kind: "declared", reward: { kind: "paid_referred_only", reason: "monthly_cap" } });
    expect(await buffunfa(referrer.id)).toBe(REFERRAL_BONUS.referrer * BigInt(REFERRAL_MONTHLY_REWARD_CAP));
    expect(await buffunfa(excedente.id)).toBe(REFERRAL_BONUS.referred);
    // Registrada mesmo sem pagar: o vínculo é o que a staff precisa enxergar depois.
    expect((await referrals.list(excedente.id)).declared).toMatchObject({ referrerPaid: false });
  });

  /** Timeline (TASK-078): declarada, paga (os dois lados) e estornada, sempre depois do commit. */
  describe("timeline da indicação (TASK-078)", () => {
    it("declaração retroativa publica declarada e paga, com os dois lados em Buffunfa", async () => {
      const referrer = await newUser("TlIndicador");
      const referred = await newUser("TlIndicado");
      timeline.clear();
      await referrals.declare(referred.id, "tlindicador");
      expect(timeline.actions().filter((a) => a.startsWith("referral."))).toEqual(["referral.declared", "referral.paid"]);
      expect(timeline.only("referral.declared")).toMatchObject({
        actor: { kind: "user", userId: referred.id, name: "TlIndicado", discordId: referred.discordId },
        target: { name: "TlIndicador", id: referrer.id, discordId: referrer.discordId },
        recordId: referred.id,
      });
      expect(timeline.only("referral.paid")).toMatchObject({
        actor: { kind: "system" },
        target: { name: "TlIndicado", id: referred.id },
        amounts: [
          { value: REFERRAL_BONUS.referred, currency: "buffunfa", label: "Indicado" },
          { value: REFERRAL_BONUS.referrer, currency: "buffunfa", label: "Indicador" },
        ],
        recordId: referred.id,
        details: [{ name: "Indicador", value: "TlIndicador" }],
      });
    });

    it("declarar antes do nick publica só a declaração; a aprovação publica o pagamento uma vez", async () => {
      const staff = await newUser("TlStaff");
      await newUser("TlIndPendente");
      const referred = await newUser(null);
      timeline.clear();
      await referrals.declare(referred.id, "tlindpendente");
      expect(timeline.ofAction("referral.paid")).toEqual([]);
      timeline.only("referral.declared");
      await approveNickFor(referred.id, "TlAprovado", staff.id);
      await approveNickFor(referred.id, "TlAprovado2", staff.id);
      expect(timeline.only("referral.paid")).toMatchObject({ target: { id: referred.id }, recordId: referred.id });
    });

    it("recusas (autoindicação, sem conta, segunda declaração) não publicam", async () => {
      const solo = await newUser("TlSolo");
      const primeiro = await newUser("TlPrimeiro");
      const referred = await newUser(null);
      await referrals.declare(referred.id, "tlprimeiro");
      timeline.clear();
      await referrals.declare(solo.id, "tlsolo");
      await referrals.declare(solo.id, "NinguemComEsseNick");
      await referrals.declare(referred.id, "tlsolo");
      await referrals.declareByDiscordId(referred.id, primeiro.discordId, "primeiro");
      expect(timeline.entries.filter((e) => e.action.startsWith("referral."))).toEqual([]);
    });

    it("teto do mês: o pagamento publica só o lado do indicado e diz por quê", async () => {
      await newUser("TlNoTeto");
      for (let i = 0; i < REFERRAL_MONTHLY_REWARD_CAP; i += 1) await referrals.declare((await newUser(`TlTeto${i}`)).id, "tlnoteto");
      const excedente = await newUser("TlExcedente");
      timeline.clear();
      await referrals.declare(excedente.id, "tlnoteto");
      const paid = timeline.only("referral.paid");
      expect(paid.amounts).toEqual([{ value: REFERRAL_BONUS.referred, currency: "buffunfa", label: "Indicado" }]);
      expect(paid.details).toContainEqual({ name: "Indicador não recebeu", value: "teto mensal de indicações pagas atingido" });
    });

    it("estorno da staff publica os dois lados negativos e o motivo; o segundo estorno não publica", async () => {
      const staff = await newUser("TlStaffEstorno");
      await grantRole(handle.db, staff.id, "staff");
      const token = (await createSession(handle.db, staff.id, new Date(Date.now() + 3_600_000))).token;
      const referrer = await newUser("TlIndEstorno");
      const referred = await newUser("TlIndicadoEstorno");
      await referrals.declare(referred.id, "tlindestorno");
      timeline.clear();
      const reverse = () =>
        request(app.getHttpServer()).post(`/api/admin/members/${referred.id}/referrals/reverse`).set("Origin", PUBLIC_URL).set("Cookie", `ah_session=${token}`).send({ reason: "bônus foi para a pessoa errada" });
      expect((await reverse()).status).toBe(200);
      expect(timeline.only("referral.reversed")).toMatchObject({
        actor: { kind: "user", userId: staff.id, name: "TlStaffEstorno" },
        target: { id: referred.id },
        amounts: [
          { value: -REFERRAL_BONUS.referred, currency: "buffunfa", label: "Indicado" },
          { value: -REFERRAL_BONUS.referrer, currency: "buffunfa", label: "Indicador" },
        ],
        recordId: referred.id,
        details: [
          { name: "Motivo", value: "bônus foi para a pessoa errada" },
          { name: "Indicador", value: "TlIndEstorno" },
        ],
      });
      expect(referrer.id).toBeTruthy();
      expect((await reverse()).status).toBe(409);
      expect(timeline.ofAction("referral.reversed")).toHaveLength(1);
    });
  });

  describe("rota da staff (AC#8)", () => {
    const session = async (userId: string) => (await createSession(handle.db, userId, new Date(Date.now() + 3_600_000))).token;
    const http = () => request(app.getHttpServer());

    it("staff lê as indicações do membro e estorna uma paga por engano", async () => {
      const staff = await newUser("StaffIndicacao");
      await grantRole(handle.db, staff.id, "staff");
      const token = await session(staff.id);
      const referrer = await newUser("IndParaEstorno");
      const referred = await newUser("IndicadoParaEstorno");
      await referrals.declare(referred.id, "indparaestorno");

      const listed = await http().get(`/api/admin/members/${referred.id}/referrals`).set("Cookie", `ah_session=${token}`).expect(200);
      expect(listed.body.declared).toMatchObject({ referrerPaid: true, reversed: false, referrer: { gameNick: "IndParaEstorno" } });

      const reason = "o indicado declarou o nick errado e o bônus foi para outra pessoa";
      const reversed = await http()
        .post(`/api/admin/members/${referred.id}/referrals/reverse`)
        .set("Origin", PUBLIC_URL)
        .set("Cookie", `ah_session=${token}`)
        .send({ reason })
        .expect(200);

      expect(reversed.body.declared).toMatchObject({ reversed: true });
      // Estorno é lançamento novo dos dois lados: nenhum lançamento foi editado nem apagado.
      expect(await buffunfa(referrer.id)).toBe(0n);
      expect(await buffunfa(referred.id)).toBe(0n);
      // Estornar de novo é recusado, e não cria um terceiro par de lançamentos.
      const again = await http().post(`/api/admin/members/${referred.id}/referrals/reverse`).set("Origin", PUBLIC_URL).set("Cookie", `ah_session=${token}`).send({ reason });
      console.log("AGAIN", again.status, JSON.stringify(again.body));
      expect(again.status).toBe(409);
      expect(await buffunfa(referrer.id)).toBe(0n);
    });

    it("estorno sem motivo é recusado", async () => {
      const staff = await newUser("StaffSemMotivo");
      await grantRole(handle.db, staff.id, "staff");
      const token = await session(staff.id);
      const referrer = await newUser("IndSemMotivo");
      const referred = await newUser("IndicadoSemMotivo");
      await referrals.declare(referred.id, "indsemmotivo");

      await http().post(`/api/admin/members/${referred.id}/referrals/reverse`).set("Origin", PUBLIC_URL).set("Cookie", `ah_session=${token}`).send({ reason: "   " }).expect(400);
      expect(await buffunfa(referrer.id)).toBe(REFERRAL_BONUS.referrer);
    });

    it("membro comum não lê nem estorna indicação alheia", async () => {
      const membro = await newUser("MembroComum074");
      const token = await session(membro.id);
      const referred = await newUser("AlvoDoMembro");

      await http().get(`/api/admin/members/${referred.id}/referrals`).set("Cookie", `ah_session=${token}`).expect(403);
      await http().post(`/api/admin/members/${referred.id}/referrals/reverse`).set("Origin", PUBLIC_URL).set("Cookie", `ah_session=${token}`).send({ reason: "quero" }).expect(403);
    });

    it("sem sessão não há leitura de indicação", async () => {
      const referred = await newUser("AlvoSemSessao");
      await http().get(`/api/admin/members/${referred.id}/referrals`).expect(401);
    });
  });
});
