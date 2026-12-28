import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Routine } from "./routine.js";

const setup = (name = "rotina-teste") => {
  const registry = new SchedulerRegistry();
  const logger = new Logger("RoutineTest");
  const erro = vi.spyOn(logger, "error").mockImplementation(() => {});
  const routine = new Routine(name, registry, logger);
  return { routine, registry, erro };
};

describe("Routine: passada sem sobreposição", () => {
  it("passada que ainda roda faz a chamada seguinte ser pulada; a pulada não executa nada", async () => {
    const { routine } = setup();
    let release!: () => void;
    const pass = vi.fn(() => new Promise<string>((resolve) => (release = () => resolve("feito"))));

    const first = routine.run(pass);
    expect(await routine.run(pass)).toBeUndefined();
    expect(pass).toHaveBeenCalledTimes(1);

    release();
    expect(await first).toBe("feito");
    // Depois que a passada termina, a seguinte roda normalmente.
    await expect(routine.run(async () => "outra")).resolves.toBe("outra");
  });

  it("chamada reentrante dentro da própria passada também é pulada", async () => {
    const { routine } = setup();
    const pass = vi.fn(async () => {
      expect(await routine.run(pass)).toBeUndefined();
      return 1;
    });
    await expect(routine.run(pass)).resolves.toBe(1);
    expect(pass).toHaveBeenCalledTimes(1);
  });
});

describe("Routine: erro vai para o log e não impede a passada seguinte", () => {
  it("rejeição vira log com o nome da rotina e a motivo; run não lança; a próxima passada roda", async () => {
    const { routine, erro } = setup("events-signups-close");
    const devolveu = await routine.run(async () => {
      throw new Error("banco caiu");
    });
    expect(devolveu).toBeUndefined();
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("events-signups-close"), expect.any(String));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("banco caiu"), expect.any(String));

    await expect(routine.run(async () => 2)).resolves.toBe(2);
  });

  it("erro que não é Error também vai para o log", async () => {
    const { routine, erro } = setup();
    await routine.run(() => Promise.reject("texto solto"));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("texto solto"), undefined);
  });

  it("no timer, uma passada que falha não para o intervalo", async () => {
    vi.useFakeTimers();
    try {
      const { routine, registry, erro } = setup();
      const pass = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("primeira falhou")).mockResolvedValue(undefined);
      routine.start(1_000, pass);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(pass).toHaveBeenCalledTimes(3);
      expect(erro).toHaveBeenCalledTimes(1);
      expect(registry.getIntervals()).toEqual(["rotina-teste"]);
      routine.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Routine: registro e timer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("start duas vezes é um timer só e um nome só no registro", async () => {
    vi.useFakeTimers();
    const { routine, registry } = setup();
    const pass = vi.fn(async () => {});
    routine.start(1_000, pass);
    routine.start(1_000, pass);
    expect(registry.getIntervals()).toEqual(["rotina-teste"]);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pass).toHaveBeenCalledTimes(1);
    routine.stop();
  });

  it("stop tira do registro e apaga o timer; segundo stop não lança", () => {
    vi.useFakeTimers();
    const { routine, registry } = setup();
    routine.start(1_000, async () => {});
    expect(routine.running).toBe(true);
    routine.stop();
    expect(routine.running).toBe(false);
    expect(registry.getIntervals()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(() => routine.stop()).not.toThrow();
  });

  it("o timer é unref: não segura o processo vivo sozinho", () => {
    const { routine, registry } = setup();
    routine.start(60_000, async () => {});
    expect(registry.getInterval("rotina-teste").hasRef()).toBe(false);
    routine.stop();
  });

  it("o disparo do timer também não sobrepõe: passada lenta pula os disparos enquanto roda", async () => {
    vi.useFakeTimers();
    const { routine } = setup();
    let release!: () => void;
    const pass = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    routine.start(1_000, pass);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(pass).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pass).toHaveBeenCalledTimes(2);
    routine.stop();
  });
});
