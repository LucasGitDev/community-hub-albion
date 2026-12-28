import { describe, expect, it } from "vitest";
import { DISCORD_CALL_TIMEOUT } from "../domain/discord-errors.js";
import { withDeadline } from "../members/ban-role-removal.service.js";
import { KeyedSerialQueue } from "./keyed-serial-queue.js";

/** Promessa que só resolve quando o teste mandar: prova que um job espera o anterior. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("KeyedSerialQueue (TASK-111, item 5)", () => {
  it("roda jobs da mesma chave um de cada vez, na ordem de chegada", async () => {
    const queue = new KeyedSerialQueue();
    const log: string[] = [];
    const first = gate();
    const a = queue.run("canal", async () => {
      log.push("a-start");
      await first.promise;
      log.push("a-end");
      return "a";
    });
    const b = queue.run("canal", async () => {
      log.push("b-start");
      return "b";
    });
    await tick();
    expect(log).toEqual(["a-start"]);
    first.open();
    await expect(Promise.all([a, b])).resolves.toEqual(["a", "b"]);
    expect(log).toEqual(["a-start", "a-end", "b-start"]);
  });

  it("chaves diferentes não esperam umas pelas outras", async () => {
    const queue = new KeyedSerialQueue();
    const blocked = gate();
    const slow = queue.run("canal-1", () => blocked.promise);
    const fast = queue.run("canal-2", async () => "livre");
    await expect(fast).resolves.toBe("livre");
    blocked.open();
    await slow;
  });

  it("um job que falha devolve o erro a quem enfileirou e não trava o próximo", async () => {
    const queue = new KeyedSerialQueue();
    const failing = queue.run("canal", async () => {
      throw new Error("sem permissão");
    });
    const next = queue.run("canal", async () => "segue");
    await expect(failing).rejects.toThrow("sem permissão");
    await expect(next).resolves.toBe("segue");
  });

  it("quando a fila esvazia, a chave sai do mapa: nada cresce para sempre, nem depois de erro", async () => {
    const queue = new KeyedSerialQueue();
    await queue.run("a", async () => 1);
    await queue.run("b", async () => {
      throw new Error("x");
    }).catch(() => undefined);
    await queue.run("c", async () => 3);
    await tick();
    expect(queue.pendingKeys).toBe(0);
  });

  it("job síncrono que lança também libera a fila", async () => {
    const queue = new KeyedSerialQueue();
    const boom = queue.run("canal", () => {
      throw new Error("síncrono");
    });
    await expect(boom).rejects.toThrow("síncrono");
    await expect(queue.run("canal", async () => "ok")).resolves.toBe("ok");
  });
});

describe("withDeadline (prazo por chamada ao Discord)", () => {
  it("devolve o valor quando a chamada responde a tempo", async () => {
    await expect(withDeadline(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
  });

  it("chamada presa vira DISCORD_CALL_TIMEOUT no prazo", async () => {
    const never = new Promise<never>(() => undefined);
    await expect(withDeadline(never, 15)).rejects.toMatchObject({ code: DISCORD_CALL_TIMEOUT });
  });

  it("uma fila cuja chamada estourou o prazo segue para o job seguinte", async () => {
    const queue = new KeyedSerialQueue();
    const stuck = queue.run("canal", () => withDeadline(new Promise<never>(() => undefined), 15));
    const next = queue.run("canal", async () => "destravou");
    await expect(stuck).rejects.toMatchObject({ code: DISCORD_CALL_TIMEOUT });
    await expect(next).resolves.toBe("destravou");
    expect(queue.pendingKeys).toBe(0);
  });
});
