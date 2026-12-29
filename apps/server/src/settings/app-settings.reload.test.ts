import "reflect-metadata";
import { SchedulerRegistry } from "@nestjs/schedule";
import { createDb, runMigrations, schema, type DbHandle } from "@albion-hub/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppSettingsScheduler, APP_SETTINGS_INTERVAL_MS, APP_SETTINGS_ROUTINE } from "./app-settings.scheduler.js";
import { AppSettingsService } from "./app-settings.service.js";

/**
 * Leitura "segurada": o `listAppSettingRows` real roda (as linhas são as de antes) e só depois espera o gate.
 * Assim dá para gravar no meio, como uma requisição de admin faria enquanto a rotina lê (TASK-122, item 2).
 */
const hold = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock("@albion-hub/db", async (orig) => {
  const real = await orig<typeof import("@albion-hub/db")>();
  return {
    ...real,
    listAppSettingRows: async (db: Parameters<typeof real.listAppSettingRows>[0]) => {
      const rows = await real.listAppSettingRows(db);
      const gate = hold.gate;
      hold.gate = null;
      if (gate) await gate;
      return rows;
    },
  };
});

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de configurações não podem ser pulados");

const KEY = "DISCORD_EVENTS_CHANNEL_ID" as const;
const OLD = "523456789012345678";
const NEW = "523456789012345679";
const OTHER = "523456789012345680";
const ACTOR_DISCORD_ID = "900000000000000001";

describe.skipIf(!baseUrl)("AppSettingsService.reload (TASK-122, itens 2 e 3)", () => {
  let handle: DbHandle;
  let service: AppSettingsService;
  let actor: string;

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    const name = `${url.pathname.slice(1)}_reload`;
    url.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(url.toString());
    handle = createDb(url.toString());
    const [user] = await handle.db
      .insert(schema.users)
      .values({ discordId: ACTOR_DISCORD_ID, discordUsername: "admin-teste" })
      .returning({ id: schema.users.id });
    actor = user!.id;
    service = new AppSettingsService(handle, {});
  }, 60_000);

  afterEach(() => {
    hold.gate = null;
  });

  afterAll(async () => {
    await handle?.close();
  });

  it("leitura que termina depois de uma gravação não sobrescreve o retrato com linhas antigas", async () => {
    await service.update(KEY, OLD, actor);
    await service.reload();
    expect(service.get(KEY)).toBe(OLD);

    // A rotina lê (linhas com OLD) e fica presa antes de terminar.
    let release!: () => void;
    hold.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reloading = service.reload();
    await vi.waitFor(() => expect(hold.gate).toBeNull());

    // Enquanto isso, o admin grava NEW.
    await service.update(KEY, NEW, actor);
    expect(service.get(KEY)).toBe(NEW);

    release();
    await reloading;

    // Sem o contador, o reload gravaria OLD aqui. Com ele, relê e fica com NEW.
    expect(service.get(KEY)).toBe(NEW);
  });

  it("o tick de 60 s recarrega um valor alterado direto no banco", async () => {
    await service.update(KEY, OLD, actor);
    await service.reload();

    // Alguém muda a linha direto no banco (sem passar pelo serviço, como um SQL manual).
    await handle.db.update(schema.appSettings).set({ value: OTHER }).where(eq(schema.appSettings.key, KEY));
    expect(service.get(KEY)).toBe(OLD);

    const scheduler = new AppSettingsScheduler(service, { intervalMs: APP_SETTINGS_INTERVAL_MS }, new SchedulerRegistry());
    await scheduler.tick();
    expect(service.get(KEY)).toBe(OTHER);
    scheduler.stop();
  });

  it("onChange avisa a chave só quando o valor mudou de verdade (gancho dos canais do mural e de eventos)", async () => {
    await service.update(KEY, NEW, actor);
    const seen: string[] = [];
    const off = service.onChange((key) => {
      seen.push(key);
    });
    try {
      await service.update(KEY, NEW, actor);
      expect(seen).toEqual([]);
      await service.update(KEY, OLD, actor);
      expect(seen).toEqual([KEY]);
    } finally {
      off();
    }
  });

  it("a rotina dispara a cada 60 s e não antes", async () => {
    vi.useFakeTimers();
    const registry = new SchedulerRegistry();
    const spy = vi.spyOn(service, "reload").mockResolvedValue();
    const scheduler = new AppSettingsScheduler(service, { intervalMs: APP_SETTINGS_INTERVAL_MS }, registry);
    try {
      expect(APP_SETTINGS_INTERVAL_MS).toBe(60_000);
      scheduler.onApplicationBootstrap();
      expect(registry.doesExist("interval", APP_SETTINGS_ROUTINE)).toBe(true);

      await vi.advanceTimersByTimeAsync(59_999);
      expect(spy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      scheduler.stop();
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});

