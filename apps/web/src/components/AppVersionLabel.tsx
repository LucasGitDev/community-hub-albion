import { shortCommit, type AppVersion } from "@albion-hub/shared";
import { useEffect, useState } from "react";
import { loadAppVersion } from "@/lib/app-version";
import { cn } from "@/lib/utils";

/**
 * `v0.1.0 · 6a7c7d3`, discreto, para quem está logado (TASK-100). Enquanto carrega, com erro ou sem
 * versão no ambiente, não renderiza nada: sem placeholder e sem espaço vazio.
 */
export function AppVersionLabel({ className }: { className?: string }) {
  const [info, setInfo] = useState<AppVersion | null>(null);

  useEffect(() => {
    let alive = true;
    void loadAppVersion().then((value) => {
      if (alive) setInfo(value);
    });
    return () => {
      alive = false;
    };
  }, []);

  const parts = [info?.version ? `v${info.version}` : null, info?.commit ? shortCommit(info.commit) : null].filter(Boolean);
  if (!info || parts.length === 0) return null;

  return (
    <p data-testid="app-version" title={info.commit ?? undefined} className={cn("num text-xs text-muted-foreground", className)}>
      {parts.join(" · ")}
    </p>
  );
}
