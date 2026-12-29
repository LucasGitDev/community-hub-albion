import "reflect-metadata";
import {
  createDb,
  createManualEntry,
  removeEntry,
  runMigrations,
  schema,
  upsertUserByDiscordId,
  type DbHandle,
} from "@albion-hub/db";
import { normalizeBlacklistIdentifier } from "@albion-hub/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { NickRequestService } from "../members/nick-request.service.js";
import { OfficialNickService } from "../members/official-nick.service.js";
import { AccountService } from "../members/account.service.js";
import { NickCorrectionService } from "../members/nick-correction.service.js";
import type { ReferralService } from "../members/referral.service.js";
import { EventSignupsService, type EventSignupChangedEvent } from "../events/event-signups.service.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { BlacklistAlertService } from "./blacklist-alert.service.js";
import type { BlacklistAlertGateway } from "./blacklist-alert.gateway.js";
import { BlacklistJoinListener } from "./blacklist-join.listener.js";
import type { EmbedView } from "../domain/embed-view.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de aviso da blacklist não podem ser pulados");

const t0 = new Date("2026-12-01T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** Texto inteiro que sai no embed: para provar o que NÃO pode aparecer (nota interna). */
const embedText = (view: EmbedView) => JSON.stringify(view);

describe.skipIf(!baseUrl)("aviso da blacklist à staff (TASK-114.04, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let url = "";
  let now = t0;
  let staffId: string;
  let seq = 0;
  const clock = () => now;
  const posted: EmbedView[] = [];
  const gateway = { post: vi.fn<BlacklistAlertGateway["post"]>() };
  const nextDiscordId = () => `80000000000000${String(++seq).padStart(3, "0")}`;

  /** Serviço novo sobre o mesmo banco: é o que um reinício faz. */
  const service = (gw: BlacklistAlertGateway = gateway, clk = clock) =>
    new BlacklistAlertService(handle, gw, clk, "https://painel.exemplo.com", { onRegistered: () => () => {} } as unknown as NickRegistrationService, {
      onSignupChanged: () => () => {},
    } as unknown as EventSignupsService);

  async function addEntry(displayName: string, identifiers: { kind: "game_nick" | "discord_id" | "discord_handle" | "common_nick" | "player_id"; value: string }[], opts: { publicText?: string; internalNote?: string } = {}) {
    const result = await createManualEntry(handle.db, {
      actorId: staffId,
      displayName,
      publicText: opts.publicText ?? null,
      internalNote: opts.internalNote ?? null,
      identifiers: identifiers.map((i) => ({ ...i, normalizedValue: normalizeBlacklistIdentifier(i.kind, i.value) })),
    });
    if (!result.ok) throw new Error("entrada de teste recusada");
    return result.entry;
  }

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_blacklist_alert`;
    target.pathname = `/${name}`;
    url = target.toString();
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(url);
    handle = createDb(url);
    staffId = (await upsertUserByDiscordId(handle.db, { discordId: "79999999999999999", discordUsername: "staff.teste" })).id;
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  beforeEach(async () => {
    now = t0;
    posted.length = 0;
    gateway.post.mockReset();
    gateway.post.mockImplementation(async (view) => {
      posted.push(view);
      return "msg-1";
    });
    await handle.db.delete(schema.blacklistAlerts);
  });

  it("entrada no servidor de quem está na lista: avisa, dizendo o identificador que coincidiu, sem mencionar notificando", async () => {
    await addEntry("Alvo Um", [{ kind: "game_nick", value: "AlvoJogo" }], { publicText: "Não paga taxa" });
    await service().alertJoin({ discordId: nextDiscordId(), username: "alvo.arroba", displayName: "AlvoJogo" });
    expect(gateway.post).toHaveBeenCalledTimes(1);
    const view = posted[0]!;
    expect(view.fields.find((f) => f.name === "O que fez")?.value).toBe("Entrou no servidor");
    expect(view.fields.find((f) => f.name === "Entrada: Alvo Um")?.value).toContain("Coincidiu por nick do jogo: AlvoJogo");
    expect(view.fields.find((f) => f.name === "Entrada: Alvo Um")?.value).toContain("Não paga taxa");
  });

  it("nick registrado: o aviso diz que registrou, e a coincidência vem do nick pedido", async () => {
    await addEntry("Alvo Dois", [{ kind: "game_nick", value: "Alvo Dois Jogo" }]);
    const user = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "dois" });
    await service().alertNick(user.id, "Alvo Dois Jogo");
    expect(posted[0]?.fields.find((f) => f.name === "O que fez")?.value).toBe("Registrou um nick");
  });

  it("inscrição em evento: avisa pela conta de quem se inscreveu", async () => {
    await addEntry("Alvo Tres", [{ kind: "discord_handle", value: "alvo.tres" }]);
    const user = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "alvo.tres" });
    await service().alertSignup(user.id);
    expect(posted[0]?.fields.find((f) => f.name === "O que fez")?.value).toBe("Se inscreveu em um evento");
    expect(posted[0]?.fields.find((f) => f.name === "Entrada: Alvo Tres")?.value).toContain("@ do Discord: alvo.tres");
  });

  it("no máximo um aviso por pessoa e tipo em 24 h, e de novo depois disso", async () => {
    await addEntry("Repetido", [{ kind: "game_nick", value: "Repetido Jogo" }]);
    const discordId = nextDiscordId();
    const member = { discordId, username: "rep", displayName: "Repetido Jogo" };
    await service().alertJoin(member);
    now = new Date(t0.getTime() + 60_000);
    await service().alertJoin(member);
    expect(gateway.post).toHaveBeenCalledTimes(1);
    now = new Date(t0.getTime() + DAY + 1);
    await service().alertJoin(member);
    expect(gateway.post).toHaveBeenCalledTimes(2);
  });

  it("reinício: serviço novo no mesmo banco não repete o aviso já dado", async () => {
    await addEntry("Reinicio", [{ kind: "game_nick", value: "Reinicio Jogo" }]);
    const member = { discordId: nextDiscordId(), username: "rein", displayName: "Reinicio Jogo" };
    await service().alertJoin(member);
    await service().alertJoin(member);
    expect(gateway.post).toHaveBeenCalledTimes(1);
  });

  it("concorrência: chamadas ao mesmo tempo geram um aviso só", async () => {
    await addEntry("Simultaneo", [{ kind: "game_nick", value: "Simultaneo Jogo" }]);
    const member = { discordId: nextDiscordId(), username: "sim", displayName: "Simultaneo Jogo" };
    const svc = service();
    await Promise.all(Array.from({ length: 6 }, () => svc.alertJoin(member)));
    expect(gateway.post).toHaveBeenCalledTimes(1);
  });

  it("envio recusado pelo Discord libera a reserva: a próxima tentativa avisa", async () => {
    await addEntry("Recusado", [{ kind: "game_nick", value: "Recusado Jogo" }]);
    const member = { discordId: nextDiscordId(), username: "rec", displayName: "Recusado Jogo" };
    gateway.post.mockRejectedValueOnce(Object.assign(new Error("Missing Access"), { code: 50001 }));
    await service().alertJoin(member);
    expect(gateway.post).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(0);
    await service().alertJoin(member);
    expect(gateway.post).toHaveBeenCalledTimes(2);
    expect(posted).toHaveLength(1);
  });

  it("nunca vaza a nota interna para o aviso", async () => {
    await addEntry("Com Nota", [{ kind: "game_nick", value: "ComNota Jogo" }], { internalNote: "NOTA-SECRETA-114-04" });
    await service().alertJoin({ discordId: nextDiscordId(), username: "nota", displayName: "ComNota Jogo" });
    expect(gateway.post).toHaveBeenCalledTimes(1);
    expect(embedText(posted[0]!)).not.toContain("NOTA-SECRETA-114-04");
  });

  it("entrada já tirada da blacklist não avisa", async () => {
    const entry = await addEntry("Tirado", [{ kind: "game_nick", value: "Tirado Jogo" }]);
    const removed = await removeEntry(handle.db, { entryId: entry.id, actorId: staffId });
    expect(removed.ok).toBe(true);
    await service().alertJoin({ discordId: nextDiscordId(), username: "tir", displayName: "Tirado Jogo" });
    expect(gateway.post).not.toHaveBeenCalled();
  });

  it("quem não está na lista não gera aviso nem reserva", async () => {
    await service().alertJoin({ discordId: nextDiscordId(), username: "livre", displayName: "Ninguem Aqui" });
    expect(gateway.post).not.toHaveBeenCalled();
    expect(await handle.db.select().from(schema.blacklistAlerts)).toHaveLength(0);
  });

  it("falha do banco é logada e não sobe para quem chamou", async () => {
    const broken = new BlacklistAlertService(
      { db: { select: () => { throw new Error("banco fora"); } } } as unknown as DbHandle,
      gateway,
      clock,
      null,
      { onRegistered: () => () => {} } as unknown as NickRegistrationService,
      { onSignupChanged: () => () => {} } as unknown as EventSignupsService,
    );
    await expect(broken.alertJoin({ discordId: "1", username: "x", displayName: "y" })).resolves.toBeUndefined();
  });

  it("a resposta da pessoa ao registrar nick é a mesma com e sem coincidência na blacklist", async () => {
    await addEntry("Igual Alvo", [{ kind: "game_nick", value: "NickIgualAlvo" }]);
    const timeline = new FakeTimelinePublisher();
    const requests = new NickRequestService(handle, timeline);
    const registration = new NickRegistrationService(
      handle,
      { lookupWithin: async () => null } as unknown as OfficialNickService,
      requests,
      { ensureFromDiscord: async () => null } as unknown as AccountService,
      {} as unknown as NickCorrectionService,
      // Indicação conferida e gravada por fora: este teste é sobre a blacklist, não sobre quem indicou (TASK-123).
      { findReferrer: async () => ({ ok: true, referrer: { id: "indicador", name: "Indicador", gameNick: "Indicador" } }), recordReferral: async () => ({ kind: "declared" }) } as unknown as ReferralService,
    );
    const alerts = new BlacklistAlertService(handle, gateway, clock, "https://painel.exemplo.com", registration, { onSignupChanged: () => () => {} } as unknown as EventSignupsService);
    alerts.onModuleInit();
    const a = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "a" });
    const b = await upsertUserByDiscordId(handle.db, { discordId: nextDiscordId(), discordUsername: "b" });
    const withMatch = await registration.register(a.id, "NickIgualAlvo", { nick: "Indicador" });
    const withoutMatch = await registration.register(b.id, "NickLivreOutro", { nick: "Indicador" });
    const shape = (r: typeof withMatch) => (r.kind === "requested" ? { kind: r.kind, created: r.created, nick: r.request.nick } : r);
    expect(shape(withMatch)).toEqual({ kind: "requested", created: true, nick: "NickIgualAlvo" });
    expect(shape(withoutMatch)).toEqual({ kind: "requested", created: true, nick: "NickLivreOutro" });
    await vi.waitFor(() => expect(gateway.post).toHaveBeenCalledTimes(1));
  });
});

describe("gatilhos do aviso (sem banco)", () => {
  const gateway = { post: vi.fn(async () => "m") };
  const fakeAlerts = { alertJoin: vi.fn(async () => {}) };

  it("entrada: o listener ignora bot e outro servidor, e não espera o serviço", () => {
    const listener = new BlacklistJoinListener(fakeAlerts as unknown as BlacklistAlertService, "111");
    const member = (guildId: string, bot = false) => ({ user: { id: "9", username: "u", bot }, guild: { id: guildId }, displayName: "U" });
    listener.onMemberAdd([member("111")] as never);
    listener.onMemberAdd([member("222")] as never);
    listener.onMemberAdd([member("111", true)] as never);
    expect(fakeAlerts.alertJoin).toHaveBeenCalledTimes(1);
    expect(fakeAlerts.alertJoin).toHaveBeenCalledWith({ discordId: "9", username: "u", displayName: "U" });
  });

  it("assina registro de nick e inscrição; inscrição que sai não avisa", async () => {
    const onRegistered = vi.fn((_listener: (e: { userId: string; nick: string }) => void) => () => {});
    const onSignupChanged = vi.fn<(listener: (e: EventSignupChangedEvent) => void) => () => void>(() => () => {});
    const svc = new BlacklistAlertService(
      {} as DbHandle,
      gateway,
      () => t0,
      null,
      { onRegistered } as unknown as NickRegistrationService,
      { onSignupChanged } as unknown as EventSignupsService,
    );
    const alertNick = vi.spyOn(svc, "alertNick").mockResolvedValue();
    const alertSignup = vi.spyOn(svc, "alertSignup").mockResolvedValue();
    svc.onModuleInit();
    const nickListener = onRegistered.mock.calls[0]![0] as (e: { userId: string; nick: string }) => void;
    nickListener({ userId: "u1", nick: "Nick" });
    const signupListener = onSignupChanged.mock.calls[0]![0];
    signupListener({ change: "join", signup: { userId: "u2" } } as EventSignupChangedEvent);
    signupListener({ change: "leave", signup: { userId: "u3" } } as EventSignupChangedEvent);
    expect(alertNick).toHaveBeenCalledWith("u1", "Nick");
    expect(alertSignup).toHaveBeenCalledTimes(1);
    expect(alertSignup).toHaveBeenCalledWith("u2");
    svc.onModuleDestroy();
  });
});
