/**
 * Versão no ar (TASK-100). `GET /api/version` devolve isto; o painel mostra versão e commit curto.
 * Qualquer campo ausente ou vazio na imagem vira `null` (dev, testes e builds sem o pipeline).
 */
export interface AppVersion {
  version: string | null;
  /** SHA completo do commit publicado. */
  commit: string | null;
  /** Data do commit em ISO UTC (igual para as duas arquiteturas). */
  builtAt: string | null;
}

/** Commit curto para exibição: 7 caracteres, como o `sha-xxxxxxx` da tag da imagem. */
export const shortCommit = (commit: string): string => commit.slice(0, 7);
