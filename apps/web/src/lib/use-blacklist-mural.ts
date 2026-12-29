import { useEffect, useState } from "react";
import type { BlacklistMuralStatusView } from "@albion-hub/shared";
import { fetchBlacklistMural } from "@/api/blacklist";

/**
 * Situação do mural da blacklist (TASK-114.03), lida uma vez ao montar. Enquanto carrega, ou se a leitura falhar, devolve
 * `null`, e as frases de `lib/blacklist.ts` então não afirmam ligado nem desligado.
 */
export function useBlacklistMural(): BlacklistMuralStatusView | null {
  const [status, setStatus] = useState<BlacklistMuralStatusView | null>(null);
  useEffect(() => {
    let alive = true;
    fetchBlacklistMural()
      .then((res) => {
        if (alive) setStatus(res.mural);
      })
      .catch(() => {
        // Falha de leitura: `null` (frase neutra). A tela da lista segue funcionando.
      });
    return () => {
      alive = false;
    };
  }, []);
  return status;
}
