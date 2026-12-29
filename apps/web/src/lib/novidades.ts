import { useSyncExternalStore } from "react";
// CHANGELOG.md mora na raiz do monorepo. Import estático via Vite `?raw`: entra no bundle no build da imagem.
import changelogRaw from "../../../../CHANGELOG.md?raw";
import { parseChangelog, type ChangelogVersion } from "./changelog";

/** Chave do localStorage com a última versão que a pessoa abriu em Novidades. */
export const NOVIDADES_KEY = "albion-hub:novidades-vista";
/** Evento da própria aba: o localStorage só avisa outras abas, então a troca local é anunciada aqui. */
const CHANGE_EVENT = "albion-hub:novidades";

/** Versões lançadas, da mais nova para a mais antiga. `Unreleased` nunca entra aqui. */
export const RELEASED_VERSIONS: ChangelogVersion[] = parseChangelog(changelogRaw).filter((v) => v.version !== "Unreleased");

/** Grupo do CHANGELOG que só interessa a quem gere o painel. O nome é fixo: ver RELEASING.md. */
export const MANAGEMENT_GROUP = "Gestão (staff e admin)";

/** Quem lê o grupo de gestão: admin ou qualquer pessoa com permissão extra. */
export const seesManagement = (user: { roles: readonly string[]; capabilities: readonly string[] }): boolean => user.roles.includes("admin") || user.capabilities.length > 0;

/** O que esta pessoa lê: sem gestão para o membro, e sem versão que ficaria vazia (nem ponto por causa dela). */
export function versionsFor(management: boolean, versions: ChangelogVersion[] = RELEASED_VERSIONS): ChangelogVersion[] {
  if (management) return versions;
  return versions.map((v) => ({ ...v, groups: v.groups.filter((g) => g.label !== MANAGEMENT_GROUP) })).filter((v) => v.groups.length > 0);
}

/** Versão mais nova lançada, ou null se o changelog não tem nenhuma. */
export function latestVersion(versions: ChangelogVersion[] = RELEASED_VERSIONS): string | null {
  return versions[0]?.version ?? null;
}

/** Há versão mais nova que a última aberta? Sem registro (primeira visita de todas) conta como nova. */
export function hasNewerVersion(seen: string | null, latest: string | null): boolean {
  return latest !== null && seen !== latest;
}

/** Lê a última versão vista. localStorage indisponível (modo privado, bloqueado) vira null, sem erro. */
export function readSeenVersion(storage: Storage | null = safeStorage()): string | null {
  try {
    return storage?.getItem(NOVIDADES_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Marca a versão como vista e avisa a barra lateral. Falha de gravação não quebra a página. */
export function markNovidadesSeen(version: string | null, storage: Storage | null = safeStorage()): void {
  if (version === null) return;
  try {
    storage?.setItem(NOVIDADES_KEY, version);
  } catch {
    // Sem gravação o ponto volta na próxima visita: aceitável, nada depende disso.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Ponto do menu: true enquanto houver versão mais nova que a última aberta. Reage à troca na mesma aba. */
export function useNovidadesDot(management: boolean): boolean {
  return useSyncExternalStore(
    subscribeNovidades,
    () => hasNewerVersion(readSeenVersion(), latestVersion(versionsFor(management))),
    () => false,
  );
}

function subscribeNovidades(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const dateExtenso = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-12-29" -> "29 de dezembro de 2026". Data sem formato AAAA-MM-DD volta como veio. */
export function formatDateExtenso(iso: string | undefined): string | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso ?? null;
  return dateExtenso.format(new Date(`${iso}T00:00:00Z`));
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
