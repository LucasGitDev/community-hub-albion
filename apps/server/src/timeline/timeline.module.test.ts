import "reflect-metadata";
import { Global, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { TIMELINE_PUBLISHER, type TimelineEntry, type TimelinePublisher } from "../domain/timeline.js";
import { AppSettingsService } from "../settings/app-settings.service.js";
import { FakeTimelinePublisher } from "./fake-timeline.publisher.js";
import { NoopTimelinePublisher } from "./noop-timeline.publisher.js";
import { TimelineModule, guardTimeline } from "./timeline.module.js";

const CHANNEL = "823456789012345678";
const entry: TimelineEntry = { action: "account.nick_approved", summary: "Nick aprovado", actor: { kind: "maintenance" } };

/** Canal vem de Configurações (TASK-122): o dublê lê o valor atual a cada chamada, como o serviço real. */
async function resolve(settings: { channel: string | null }, options: Parameters<typeof TimelineModule.register>[0], client?: unknown) {
  @Global()
  @Module({
    providers: [
      { provide: Client, useValue: client },
      { provide: AppSettingsService, useValue: { get: () => settings.channel } },
    ],
    exports: [Client, AppSettingsService],
  })
  class FakeDiscordModule {}
  const moduleRef = await Test.createTestingModule({ imports: [FakeDiscordModule, TimelineModule.register(options)] }).compile();
  return moduleRef.get<TimelinePublisher>(TIMELINE_PUBLISHER);
}

describe("TimelineModule (TASK-076, T6; TASK-122)", () => {
  it("sem canal escolhido fica ligada, não publica e não reclama (TASK-122)", async () => {
    let fetches = 0;
    const client = { channels: { fetch: async () => { fetches++; return null; } } };
    const publisher = await resolve({ channel: null }, { bot: true }, client);
    expect(publisher).not.toBeInstanceOf(NoopTimelinePublisher);
    expect(() => publisher.publish(entry)).not.toThrow();
    // Espera a fila de envio esvaziar: sem canal, nenhuma chamada ao Discord.
    await new Promise((r) => setTimeout(r, 20));
    expect(fetches).toBe(0);
  });

  it("sem bot fica desligada (no-op), mesmo com canal escolhido", async () => {
    expect(await resolve({ channel: CHANNEL }, { bot: false })).toBeInstanceOf(NoopTimelinePublisher);
  });

  it("com bot e canal publica no canal escolhido pelo cliente do Discord", async () => {
    const sent: string[] = [];
    let settled!: () => void;
    const done = new Promise<void>((r) => (settled = r));
    const client = {
      channels: {
        fetch: async (id: string) => ({
          send: async () => {
            sent.push(id);
            settled();
          },
        }),
      },
    };
    const publisher = await resolve({ channel: CHANNEL }, { bot: true }, client);
    publisher.publish(entry);
    await done;
    expect(sent).toEqual([CHANNEL]);
  });

  it("trocar o canal nas configurações vale no próximo envio, sem reiniciar (TASK-122)", async () => {
    const sent: string[] = [];
    const client = {
      channels: {
        fetch: async (id: string) => ({
          send: async () => {
            sent.push(id);
          },
        }),
      },
    };
    const settings = { channel: CHANNEL as string | null };
    const publisher = await resolve(settings, { bot: true }, client);
    publisher.publish(entry);
    await vi.waitFor(() => expect(sent).toEqual([CHANNEL]));
    settings.channel = "923456789012345678";
    publisher.publish(entry);
    await vi.waitFor(() => expect(sent).toEqual([CHANNEL, "923456789012345678"]));
    settings.channel = null;
    publisher.publish(entry);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([CHANNEL, "923456789012345678"]);
  });

  it("dublê de teste substitui qualquer implementação", async () => {
    const fake = new FakeTimelinePublisher();
    const publisher = await resolve({ channel: CHANNEL }, { bot: true, publisher: fake });
    publisher.publish(entry);
    expect(fake.actions()).toEqual(["account.nick_approved"]);
  });

  it("guardTimeline: implementação que lança vira aviso, nunca erro para quem publicou", () => {
    const warnings: string[] = [];
    const broken: TimelinePublisher = { publish: () => { throw new Error("banco fora"); } };
    expect(() => guardTimeline(broken, { warn: (m: string) => void warnings.push(m) }).publish(entry)).not.toThrow();
    expect(warnings).toEqual(["Timeline: publicação falhou e foi ignorada (banco fora)"]);
    expect(() => guardTimeline(broken, { warn: () => { throw new Error("log off"); } }).publish(entry)).not.toThrow();
    expect(() => guardTimeline({ publish: () => { throw "x"; } }, { warn: () => {} }).publish(entry)).not.toThrow();
  });
});
