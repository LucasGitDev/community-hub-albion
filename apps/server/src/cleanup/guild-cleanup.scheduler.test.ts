import "reflect-metadata";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Test } from "@nestjs/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GUILD_CLEANUP_CLOCK, GuildCleanupService } from "./guild-cleanup.service.js";
import { GUILD_CLEANUP_ROUTINE, GUILD_CLEANUP_TICK_MS, GuildCleanupScheduler } from "./guild-cleanup.scheduler.js";

/*
 * Horários em UTC, porque Brasília é UTC-3 (sem horário de verão desde 2019): 03:59 de Brasília = 06:59Z,
 * 04:00 = 07:00Z, 05:00 = 08:00Z, 02:00 = 05:00Z, 09:00 = 12:00Z. Os testes não dependem do TZ do processo.
 */

/** Relógio mentiroso: o agendador só olha para ele, então dá para percorrer uma madrugada em 3 linhas. */
const schedulerAt = (start: Date) => {
  let now = start;
  const run = vi.fn(async () => ({ deactivated: 0 }));
  const service = { run } as unknown as GuildCleanupService;
  const registry = new SchedulerRegistry();
  const scheduler = new GuildCleanupScheduler(service, () => now, 60_000, registry);
  return { scheduler, run, registry, travel: (to: Date) => (now = to) };
};

describe("agendamento da limpeza diária: 4h de Brasília (TASK-049 AC#1, TASK-102 AC#6)", () => {
  let scheduler: GuildCleanupScheduler | undefined;
  afterEach(() => {
    scheduler?.stop();
    scheduler = undefined;
    vi.useRealTimers();
  });

  it("não roda ao subir: só o horário dispara", async () => {
    const env = schedulerAt(new Date("2026-09-16T12:00:00Z")); // 09:00 de Brasília, 16/09
    scheduler = env.scheduler;
    scheduler.start();
    await scheduler.tick();
    expect(env.run).not.toHaveBeenCalled();
    expect(scheduler.scheduledFor).toEqual(new Date("2026-09-17T07:00:00Z")); // 04:00 de 17/09
  });

  it("03:59 de Brasília não roda; 04:00 roda uma vez; não roda de novo no mesmo dia", async () => {
    const { scheduler: s, run, travel } = schedulerAt(new Date("2026-09-16T12:00:00Z"));
    scheduler = s;
    scheduler.start();

    travel(new Date("2026-09-17T06:59:00Z")); // 03:59
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();

    travel(new Date("2026-09-17T07:00:00Z")); // 04:00
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.scheduledFor).toEqual(new Date("2026-09-18T07:00:00Z"));

    // Os tiques seguintes do mesmo dia não repetem a passada.
    travel(new Date("2026-09-17T07:05:00Z"));
    await scheduler.tick();
    travel(new Date("2026-09-17T13:00:00Z")); // 10:00
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);

    travel(new Date("2026-09-18T06:59:00Z")); // 03:59 do dia seguinte
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);
    travel(new Date("2026-09-18T07:01:00Z")); // 04:01 do dia seguinte
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("subir às 05:00 não roda e marca o dia seguinte", async () => {
    const { scheduler: s, run } = schedulerAt(new Date("2026-09-17T08:00:00Z")); // 05:00 de Brasília
    scheduler = s;
    scheduler.start();
    expect(scheduler.scheduledFor).toEqual(new Date("2026-09-18T07:00:00Z"));
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
  });

  it("salto de relógio de 02:00 para 09:00 roda uma vez só", async () => {
    const { scheduler: s, run, travel } = schedulerAt(new Date("2026-09-17T05:00:00Z")); // 02:00
    scheduler = s;
    scheduler.start();
    expect(scheduler.scheduledFor).toEqual(new Date("2026-09-17T07:00:00Z"));

    travel(new Date("2026-09-17T12:00:00Z")); // 09:00: o processo acordou depois do horário
    await scheduler.tick();
    travel(new Date("2026-09-17T12:05:00Z"));
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.scheduledFor).toEqual(new Date("2026-09-18T07:00:00Z"));
  });

  it("não sobrepõe: tique enquanto a passada demorada roda não empilha outra", async () => {
    const { scheduler: s, run, travel } = schedulerAt(new Date("2026-09-16T12:00:00Z"));
    scheduler = s;
    let release!: () => void;
    run.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ deactivated: 0 }))));
    scheduler.start();
    travel(new Date("2026-09-17T07:00:00Z"));

    const first = scheduler.tick();
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it("start é idempotente: não cria segundo registro nem antecipa a passada", () => {
    const { scheduler: s, registry } = schedulerAt(new Date("2026-09-17T08:00:00Z"));
    scheduler = s;
    scheduler.start();
    const agendado = scheduler.scheduledFor;
    scheduler.start();
    expect(scheduler.scheduledFor).toEqual(agendado);
    expect(registry.getIntervals()).toEqual([GUILD_CLEANUP_ROUTINE]);
  });

  it("o timer de verdade (fake timers) dispara a passada no horário e não antes", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-16T12:00:00Z") });
    const run = vi.fn(async () => ({ deactivated: 0 }));
    const registry = new SchedulerRegistry();
    scheduler = new GuildCleanupScheduler({ run } as unknown as GuildCleanupService, () => new Date(Date.now()), 5 * 60_000, registry);
    scheduler.start();

    await vi.advanceTimersByTimeAsync(19 * 3_600_000 - 1); // 06:59:59,999Z: 03:59:59 de Brasília, ainda não
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); // 07:00Z: 04:00 de Brasília, no tique que cai exatamente aqui
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("falha numa passada (TASK-102 AC#3)", () => {
  let scheduler: GuildCleanupScheduler | undefined;
  afterEach(() => {
    scheduler?.stop();
    scheduler = undefined;
  });

  it("erro do banco na passada vai para o log, o tique não lança e a passada do dia seguinte acontece", async () => {
    const { scheduler: s, run, travel } = schedulerAt(new Date("2026-09-16T12:00:00Z"));
    scheduler = s;
    const erro = vi.spyOn(scheduler["logger"], "error").mockImplementation(() => {});
    run.mockRejectedValueOnce(new Error("conexão caiu no meio da limpeza"));
    scheduler.start();

    travel(new Date("2026-09-17T07:00:00Z"));
    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("conexão caiu no meio da limpeza"), expect.any(String));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining(GUILD_CLEANUP_ROUTINE), expect.any(String));

    // Não repete no mesmo dia depois da falha.
    travel(new Date("2026-09-17T09:00:00Z"));
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1);

    // A passada de amanhã acontece normalmente.
    travel(new Date("2026-09-18T07:00:00Z"));
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("erro no timer não derruba o processo nem para as próximas passadas", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-16T12:00:00Z") });
    const run = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(new Error("falha de rede")).mockResolvedValue({ deactivated: 0 });
    const registry = new SchedulerRegistry();
    scheduler = new GuildCleanupScheduler({ run } as unknown as GuildCleanupService, () => new Date(Date.now()), 5 * 60_000, registry);
    const erro = vi.spyOn(scheduler["logger"], "error").mockImplementation(() => {});
    scheduler.start();

    await vi.advanceTimersByTimeAsync(19 * 3_600_000 + 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("falha de rede"), expect.any(String));

    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("registro no agendador do Nest (TASK-102 AC#1 e AC#5)", () => {
  it("aparece no SchedulerRegistry com o nome da rotina e some no app.close(), sem timer pendente", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-16T12:00:00Z") });
    const moduleRef = await Test.createTestingModule({
      providers: [
        SchedulerRegistry,
        GuildCleanupScheduler,
        { provide: GuildCleanupService, useValue: { run: vi.fn(async () => ({})) } },
        { provide: GUILD_CLEANUP_CLOCK, useValue: () => new Date(Date.now()) },
        { provide: GUILD_CLEANUP_TICK_MS, useValue: 5 * 60_000 },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const registry = moduleRef.get(SchedulerRegistry);
    const scheduler = moduleRef.get(GuildCleanupScheduler);

    expect(registry.getIntervals()).toEqual([]);
    scheduler.start();
    expect(registry.getIntervals()).toEqual([GUILD_CLEANUP_ROUTINE]);
    expect(vi.getTimerCount()).toBe(1);

    await app.close();
    expect(registry.getIntervals()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
