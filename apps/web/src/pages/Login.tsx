import { loginErrorMessage } from "@albion-hub/shared";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { DISCORD_LOGIN_URL } from "@/auth/api";
import { useAuth } from "@/auth/AuthProvider";
import { FullPageStatus } from "@/auth/guards";
import { Button } from "@/components/ui/button";
import { Swords } from "lucide-react";
import { ThemeToggle } from "@/theme/theme";
import { safeEventPagePath } from "@/lib/events";

function DiscordMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
      <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.6 0L8.6 3a19.7 19.7 0 0 0-4.9 1.4C.6 9 0 13.5.3 18a19.9 19.9 0 0 0 6 3l1.3-2.1c-.7-.3-1.4-.6-2-1l.5-.4a14.2 14.2 0 0 0 12 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.6ZM8.5 15.3c-1.2 0-2.1-1.1-2.1-2.4s.9-2.4 2.1-2.4 2.2 1.1 2.1 2.4c0 1.3-.9 2.4-2.1 2.4Zm7 0c-1.2 0-2.1-1.1-2.1-2.4s.9-2.4 2.1-2.4 2.2 1.1 2.1 2.4c0 1.3-.9 2.4-2.1 2.4Z" />
    </svg>
  );
}

export function Login() {
  const { state } = useAuth();
  const [params] = useSearchParams();
  const error = params.get("erro");
  // Veio de uma página de evento (RequireAuth manda o caminho no `state`): o login volta para ela (TASK-110).
  const location = useLocation();
  const from = safeEventPagePath((location.state as { from?: unknown } | null)?.from);
  const loginUrl = from ? `${DISCORD_LOGIN_URL}?voltar=${encodeURIComponent(from)}` : DISCORD_LOGIN_URL;

  if (state.status === "authenticated") return <Navigate to={from ?? "/carteira"} replace />;
  if (state.status === "loading") return <FullPageStatus>Carregando…</FullPageStatus>;

  return (
    <div className="relative grid min-h-dvh place-items-center px-4 py-12">
      <ThemeToggle className="absolute top-4 right-4" />
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-lg bg-foreground text-background">
            <Swords className="size-5" aria-hidden />
          </span>
          <h1 className="text-3xl font-semibold">Toca da Turma</h1>
        </div>
        <p className="mt-4 text-lg text-muted-foreground">Sua prata dos loot splits da comunidade, com extrato de cada evento e pedido de saque.</p>

        {from && !error && <p className="mt-6 text-lg font-medium">Entre para ver o evento.</p>}

        {error && (
          <p role="alert" className="mt-6 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm">
            {loginErrorMessage(error)}
          </p>
        )}

        <Button asChild className="mt-8 h-11 w-full bg-[#5865f2] text-white hover:bg-[#4752c4]">
          <a href={loginUrl}>
            <DiscordMark />
            Entrar com Discord
          </a>
        </Button>

        <p className="mt-4 text-xs text-muted-foreground">Só membros do servidor da comunidade conseguem entrar.</p>
      </div>
    </div>
  );
}
