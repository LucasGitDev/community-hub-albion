import type { AppVersion } from "@albion-hub/shared";

let pending: Promise<AppVersion | null> | null = null;

/**
 * Versão no ar (TASK-100). Uma única requisição por carregamento da página: a barra lateral e o perfil
 * no celular leem o mesmo resultado. Erro de rede, HTTP fora de 200 ou JSON inesperado viram `null`,
 * sem toast: a versão é informação de canto, não pode atrapalhar a tela.
 */
export function loadAppVersion(): Promise<AppVersion | null> {
  pending ??= fetch("/api/version", { credentials: "same-origin", headers: { Accept: "application/json" } })
    .then(async (res) => (res.ok ? ((await res.json()) as AppVersion) : null))
    .catch(() => null);
  return pending;
}
