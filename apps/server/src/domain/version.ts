import type { AppVersion } from "@albion-hub/shared";

/**
 * Normaliza a versão lida do ambiente (TASK-100). Função pura: recebe o `source` (process.env no
 * controller, objeto literal nos testes). Ausente ou só espaços vira `null`; nunca lança.
 */
export function buildVersionInfo(source: Record<string, string | undefined>): AppVersion {
  return {
    version: clean(source.APP_VERSION),
    commit: clean(source.APP_COMMIT),
    builtAt: clean(source.APP_BUILT_AT),
  };
}

const clean = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};
