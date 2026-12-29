import { describe, expect, it, vi } from "vitest";
import type { AppSettingsService } from "../settings/app-settings.service.js";
import type { AppSettingKey } from "@albion-hub/shared";
import type { BlacklistMuralService } from "./blacklist-mural.service.js";
import type { EventEmbedService } from "./event-embed.service.js";
import { SettingsChangeSyncService } from "./settings-change-sync.service.js";

/** Troca de canal em Configurações refaz a mensagem na hora (TASK-122, item 4): só os dois canais disparam. */
describe("SettingsChangeSyncService", () => {
  function wire() {
    let listener: ((key: AppSettingKey) => void) | null = null;
    const settings = { onChange: vi.fn((l: (key: AppSettingKey) => void) => (listener = l, () => undefined)) } as unknown as AppSettingsService;
    const events = { syncOpenEvents: vi.fn().mockResolvedValue(undefined) } as unknown as EventEmbedService;
    const mural = { request: vi.fn().mockResolvedValue(undefined) } as unknown as BlacklistMuralService;
    const service = new SettingsChangeSyncService(settings, events, mural);
    service.onModuleInit();
    const change = (key: AppSettingKey) => listener!(key);
    return { events, mural, change };
  }

  it("canal de eventos trocado refaz os eventos abertos agora", () => {
    const { events, mural, change } = wire();
    change("DISCORD_EVENTS_CHANNEL_ID");
    expect(events.syncOpenEvents).toHaveBeenCalledTimes(1);
    expect(mural.request).not.toHaveBeenCalled();
  });

  it("mural da blacklist trocado pede uma passada agora", () => {
    const { events, mural, change } = wire();
    change("DISCORD_BLACKLIST_CHANNEL_ID");
    expect(mural.request).toHaveBeenCalledTimes(1);
    expect(events.syncOpenEvents).not.toHaveBeenCalled();
  });

  it("outras chaves não disparam nenhuma sincronização", () => {
    const { events, mural, change } = wire();
    change("DISCORD_STAFF_CHANNEL_ID");
    expect(events.syncOpenEvents).not.toHaveBeenCalled();
    expect(mural.request).not.toHaveBeenCalled();
  });
});
