/**
 * Cópia para a área de transferência (TASK-119). Tenta `navigator.clipboard`; quando ele não existe (página
 * fora de contexto seguro, como um IP da rede local) ou recusa, copia pela seleção de um campo escondido.
 * Quem chama decide o que mostrar no `failed`: a tela mostra o texto num campo já selecionado.
 */

export type CopyResult = "clipboard" | "selection" | "failed";

/** O que a cópia usa do ambiente. Injetável para o teste rodar sem navegador. */
export interface CopyEnv {
  clipboard?: { writeText(text: string): Promise<void> } | undefined;
  document?: {
    createElement(tag: "textarea"): HTMLTextAreaElement;
    body: { appendChild(node: HTMLTextAreaElement): unknown; removeChild(node: HTMLTextAreaElement): unknown };
    execCommand(command: "copy"): boolean;
  };
}

/** Ambiente real do navegador; fora dele (teste, SSR), não há nada para copiar. */
const browserEnv = (): CopyEnv => ({
  clipboard: typeof navigator === "undefined" ? undefined : navigator.clipboard,
  document: typeof document === "undefined" ? undefined : document,
});

export async function copyText(text: string, env: CopyEnv = browserEnv()): Promise<CopyResult> {
  try {
    if (env.clipboard) {
      await env.clipboard.writeText(text);
      return "clipboard";
    }
  } catch {
    // Recusado (permissão, foco fora da página): cai para a seleção abaixo.
  }
  return copyBySelection(text, env.document) ? "selection" : "failed";
}

/** Seleciona um campo com o texto e manda o `copy` do navegador. Falha vira `false`, nunca exceção. */
function copyBySelection(text: string, doc: CopyEnv["document"]): boolean {
  if (!doc) return false;
  try {
    const field = doc.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    doc.body.appendChild(field);
    try {
      field.select();
      field.setSelectionRange(0, text.length);
      return doc.execCommand("copy");
    } finally {
      doc.body.removeChild(field);
    }
  } catch {
    return false;
  }
}
