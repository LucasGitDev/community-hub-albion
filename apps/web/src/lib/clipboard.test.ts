import { describe, expect, it, vi } from "vitest";
import { copyText, type CopyEnv } from "./clipboard";

/** Campo de texto falso: guarda o valor e registra as seleções e a remoção. */
function fakeDocument(execResult: boolean | Error) {
  const appended: unknown[] = [];
  const removed: unknown[] = [];
  const exec = vi.fn((_command: "copy") => {
    if (execResult instanceof Error) throw execResult;
    return execResult;
  });
  const doc: NonNullable<CopyEnv["document"]> = {
    createElement: () => ({ value: "", style: {}, select: vi.fn(), setSelectionRange: vi.fn(), setAttribute: vi.fn() }) as unknown as HTMLTextAreaElement,
    body: {
      appendChild: (node) => appended.push(node),
      removeChild: (node) => removed.push(node),
    },
    execCommand: exec,
  };
  return { doc, exec, appended, removed };
}

describe("copyText (TASK-119, AC#5)", () => {
  it("sucesso pela API do navegador", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    const { doc, exec } = fakeDocument(true);
    await expect(copyText("/invite Nick", { clipboard: { writeText }, document: doc })).resolves.toBe("clipboard");
    expect(writeText).toHaveBeenCalledWith("/invite Nick");
    expect(exec).not.toHaveBeenCalled();
  });

  it("sem API de área de transferência, copia pela seleção e remove o campo", async () => {
    const { doc, exec, appended, removed } = fakeDocument(true);
    await expect(copyText("/invite Nick", { clipboard: undefined, document: doc })).resolves.toBe("selection");
    expect(exec).toHaveBeenCalledWith("copy");
    expect(appended).toHaveLength(1);
    expect(removed).toEqual(appended);
  });

  it("API recusada cai para a seleção", async () => {
    const writeText = vi.fn(async (_text: string) => {
      throw new Error("NotAllowedError");
    });
    const { doc } = fakeDocument(true);
    await expect(copyText("/invite Nick", { clipboard: { writeText }, document: doc })).resolves.toBe("selection");
  });

  it("falha dupla: API recusada e seleção sem sucesso devolve failed, sem lançar", async () => {
    const writeText = vi.fn(async (_text: string) => {
      throw new Error("NotAllowedError");
    });
    const { doc, removed, appended } = fakeDocument(false);
    await expect(copyText("/invite Nick", { clipboard: { writeText }, document: doc })).resolves.toBe("failed");
    expect(removed).toEqual(appended);
  });

  it("falha dupla também quando o comando de cópia lança", async () => {
    const { doc, removed, appended } = fakeDocument(new Error("boom"));
    await expect(copyText("/invite Nick", { clipboard: undefined, document: doc })).resolves.toBe("failed");
    expect(removed).toEqual(appended);
  });

  it("sem API e sem documento devolve failed", async () => {
    await expect(copyText("/invite Nick", { clipboard: undefined, document: undefined })).resolves.toBe("failed");
  });
});
