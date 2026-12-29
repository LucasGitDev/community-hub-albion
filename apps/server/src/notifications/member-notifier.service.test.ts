import "reflect-metadata";
import { createDb, runMigrations, setDmNoticesEnabled, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmbedView } from "../domain/embed-view.js";
import type { MemberNotice } from "../domain/member-notice.js";
import { MemberNotifierService, type MemberDmGateway, type MemberNoticeOptions } from "./member-notifier.service.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do serviço de avisos não podem ser pulados");

const OPTIONS: MemberNoticeOptions = { timeoutMs: 30, retries: 2, retryDelayMs: 1 };

/** Gateway com roteiro: cada chamada consome um passo (`ok`, erro com código, ou travado até o prazo). */
class ScriptedDm implements MemberDmGateway {
  readonly sent: { discordId: string; view: EmbedView }[] = [];
  calls = 0;
  constructor(private readonly steps: ("ok" | "stall" | { code: unknown } | "throw-sync")[] = []) {}
  sendDirect(discordId: string, view: EmbedView): Promise<void> {
    this.calls++;
    const step = this.steps.shift() ?? "ok";
    if (step === "throw-sync") throw new Error("explodiu");
    if (step === "stall") return new Promise(() => {});
    if (step !== "ok") return Promise.reject(Object.assign(new Error("falhou"), step));
    this.sent.push({ discordId, view });
    return Promise.resolve();
  }
}

/**
 * Serviço de avisos no privado (TASK-109, decisão 3 e 4) no Postgres real: a checagem de destinatário é lida na
 * hora do envio, e o que o Discord recusa ou atrasa não pode travar a fila nem repetir sem fim.
 */
describe.skipIf(!baseUrl)("serviço de avisos no privado (TASK-109)", () => {
  let handle: DbHandle;
  let seq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_server_notifier`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function person(opts: { enabled?: boolean; banned?: boolean; left?: boolean } = {}) {
    const user = await upsertUserByDiscordId(handle.db, { discordId: `9810000000000000${String(++seq).padStart(2, "0")}`, discordUsername: `avisado${seq}` });
    if (opts.enabled === false) await setDmNoticesEnabled(handle.db, user.id, false);
    if (opts.banned) await handle.db.execute(sql`update users set banned_at = now() where id = ${user.id}`);
    if (opts.left) await handle.db.execute(sql`update users set left_guild_at = now() where id = ${user.id}`);
    return user;
  }

  const shopNotice = (userId: string): MemberNotice => ({ kind: "shop_delivered", userId, itemName: "Bolsa T8", price: 300n });

  it("envia ao dono com o aviso montado e na ordem em que chegou", async () => {
    const a = await person();
    const b = await person();
    const dm = new ScriptedDm();
    const svc = new MemberNotifierService(handle, dm, "https://painel.exemplo", OPTIONS);
    svc.notify(shopNotice(a.id));
    svc.notify(shopNotice(b.id));
    await svc.idle();
    expect(dm.sent.map((s) => s.discordId)).toEqual([a.discordId, b.discordId]);
    expect(dm.sent[0]!.view.title).toBe("Pedido entregue");
    expect(dm.sent[0]!.view.description).toContain("https://painel.exemplo/loja");
    expect(dm.sent[0]!.view.description).toContain("Para desligar estes avisos");
  });

  it("não envia para banido, para quem saiu da guilda, nem para quem desligou; e não envia para quem não existe", async () => {
    const banido = await person({ banned: true });
    const saiu = await person({ left: true });
    const desligado = await person({ enabled: false });
    const dm = new ScriptedDm();
    const svc = new MemberNotifierService(handle, dm, null, OPTIONS);
    for (const id of [banido.id, saiu.id, desligado.id, "00000000-0000-4000-8000-0000000000aa"]) svc.notify(shopNotice(id));
    await svc.idle();
    expect(dm.calls).toBe(0);
  });

  it("preferência é lida na hora do envio: desligar antes do envio cancela o aviso já enfileirado", async () => {
    const a = await person();
    const dm = new ScriptedDm();
    const svc = new MemberNotifierService(handle, dm, null, OPTIONS);
    svc.notify(shopNotice(a.id));
    await svc.idle();
    expect(dm.sent).toHaveLength(1);

    // Enfileira com o aviso ligado, mas a pessoa desliga antes da fila chegar até ele.
    const busy = new ScriptedDm(["stall"]);
    const slow = new MemberNotifierService(handle, busy, null, { ...OPTIONS, timeoutMs: 5, retries: 0 });
    slow.notify(shopNotice(a.id));
    await vi.waitFor(() => expect(busy.calls).toBe(1));
    await setDmNoticesEnabled(handle.db, a.id, false);
    const queued = new ScriptedDm();
    const later = new MemberNotifierService(handle, queued, null, OPTIONS);
    later.notify(shopNotice(a.id));
    await later.idle();
    expect(queued.calls).toBe(0);
  });

  it("DM bloqueada (50007) não tenta de novo", async () => {
    const a = await person();
    const dm = new ScriptedDm([{ code: 50007 }]);
    const svc = new MemberNotifierService(handle, dm, null, OPTIONS);
    svc.notify(shopNotice(a.id));
    await svc.idle();
    expect(dm.calls).toBe(1);
    expect(dm.sent).toEqual([]);
  });

  it("erro passageiro tenta mais duas vezes e para no fim, sem travar a fila", async () => {
    const a = await person();
    const b = await person();
    const dm = new ScriptedDm([{ code: 500 }, { code: 500 }, { code: 500 }]);
    const svc = new MemberNotifierService(handle, dm, null, OPTIONS);
    svc.notify(shopNotice(a.id));
    svc.notify(shopNotice(b.id));
    await svc.idle();
    expect(dm.calls).toBe(4);
    expect(dm.sent.map((s) => s.discordId)).toEqual([b.discordId]);
  });

  it("erro passageiro que some numa nova tentativa entrega o aviso", async () => {
    const a = await person();
    const dm = new ScriptedDm([{ code: 500 }]);
    const svc = new MemberNotifierService(handle, dm, null, OPTIONS);
    svc.notify(shopNotice(a.id));
    await svc.idle();
    expect(dm.calls).toBe(2);
    expect(dm.sent).toHaveLength(1);
  });

  it("Discord travado: o prazo por chamada corta a espera e a fila segue", async () => {
    const a = await person();
    const b = await person();
    const dm = new ScriptedDm(["stall", "stall", "stall"]);
    const svc = new MemberNotifierService(handle, dm, null, { timeoutMs: 10, retries: 2, retryDelayMs: 1 });
    svc.notify(shopNotice(a.id));
    svc.notify(shopNotice(b.id));
    await svc.idle();
    expect(dm.calls).toBe(3 + 1);
    expect(dm.sent.map((s) => s.discordId)).toEqual([b.discordId]);
  });

  it("gateway que lança na hora e erro no banco nunca sobem para quem chamou", async () => {
    const a = await person();
    const dm = new ScriptedDm(["throw-sync"]);
    const svc = new MemberNotifierService(handle, dm, null, { ...OPTIONS, retries: 0 });
    expect(() => svc.notify(shopNotice(a.id))).not.toThrow();
    expect(() => svc.notify(shopNotice("nao-e-uuid"))).not.toThrow();
    await expect(svc.idle()).resolves.toBeUndefined();
  });
});
