import { Check, Copy } from "lucide-react";
import { createContext, useCallback, useContext, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/clipboard";
import { buildGameCommand } from "@/lib/game-commands";
import { cn } from "@/lib/utils";

/**
 * Cópia de `/invite Nick` e do nick na lista de inscritos (TASK-119, NJ4). As marcas de "já copiado" ficam
 * no provider, que vive na tela do evento: sobrevivem à atualização automática da lista, e são por evento e
 * por pessoa. Falha de cópia mostra o texto num campo já selecionado, para copiar à mão.
 */

type Failure = { text: string } | null;

interface InviteCopyControls {
  copied: (userId: string) => boolean;
  copyInvite: (userId: string, gameNick: string) => Promise<void>;
  copyNick: (gameNick: string) => Promise<void>;
}

interface InviteCopyState extends InviteCopyControls {
  eventId: string;
  marks: Record<string, string[]>;
  count: number;
  clearMarks: () => void;
  announcement: string;
  failure: Failure;
  dismissFailure: () => void;
}

const InviteCopyContext = createContext<InviteCopyState | null>(null);

function useInviteCopyState(): InviteCopyState {
  const state = useContext(InviteCopyContext);
  if (!state) throw new Error("Cópia de comando usada fora de InviteCopyProvider.");
  return state;
}

/** Controles de cópia da lista do evento. A linha usa isto; o provider fica na tela do evento. */
export function useInviteCopy(): InviteCopyControls {
  return useInviteCopyState();
}

/** Marcas por evento e por pessoa, com o anúncio para leitor de tela e a falha de cópia. */
export function InviteCopyProvider({ eventId, children }: { eventId: string; children: ReactNode }) {
  const [marks, setMarks] = useState<Record<string, string[]>>({});
  const [announcement, setAnnouncement] = useState("");
  const [failure, setFailure] = useState<Failure>(null);

  const copy = useCallback(
    async (text: string, userId: string | null, copiedLabel: string) => {
      const result = await copyText(text);
      if (result === "failed") {
        setFailure({ text });
        setAnnouncement(`Não foi possível copiar. O texto está no campo para copiar à mão.`);
        return;
      }
      setFailure(null);
      if (userId) {
        setMarks((prev) => ({ ...prev, [eventId]: [...new Set([...(prev[eventId] ?? []), userId])] }));
      }
      setAnnouncement(`${copiedLabel}: ${text}`);
    },
    [eventId],
  );

  const value = useMemo<InviteCopyState>(() => {
    const done = marks[eventId] ?? [];
    return {
      eventId,
      marks,
      count: done.length,
      copied: (userId) => done.includes(userId),
      copyInvite: (userId, gameNick) => copy(buildGameCommand("invite", gameNick), userId, "Copiado"),
      copyNick: (gameNick) => copy(gameNick.trim(), null, "Nick copiado"),
      clearMarks: () => setMarks((prev) => ({ ...prev, [eventId]: [] })),
      announcement,
      failure,
      dismissFailure: () => setFailure(null),
    };
  }, [marks, eventId, announcement, failure, copy]);

  return <InviteCopyContext.Provider value={value}>{children}</InviteCopyContext.Provider>;
}

/** Anúncio para leitor de tela e, na falha de cópia, o campo com o texto selecionado. */
export function InviteCopyStatus() {
  const { failure, dismissFailure, announcement } = useInviteCopyState();
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {failure && <CopyFallback text={failure.text} onDismiss={dismissFailure} />}
    </>
  );
}

/**
 * Faixa logo acima da lista: quantos já foram copiados e "Limpar marcas". Fica sempre ali, com altura fixa:
 * se aparecesse só depois da primeira cópia, empurraria as linhas e o próximo clique cairia na pessoa errada.
 */
export function InviteCopyBar({ total }: { total: number }) {
  const { count, clearMarks } = useInviteCopyState();
  return (
    <div className="flex h-12 items-center justify-between gap-3 px-4">
      <span className="num text-xs text-muted-foreground">
        /invite: {count} de {total} {total === 1 ? "copiado" : "copiados"}
      </span>
      {count > 0 && (
        <Button variant="ghost" size="sm" className="h-11 sm:h-8" onClick={clearMarks}>
          Limpar marcas
        </Button>
      )}
    </div>
  );
}

/**
 * Falha de cópia: diálogo com o texto já selecionado. Diálogo, e não um aviso no topo da lista: com 20
 * inscritos ele ficaria fora da tela, e focar o campo rolaria a página para longe da linha clicada.
 */
function CopyFallback({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          field.current?.focus();
          field.current?.select();
        }}
      >
        <DialogHeader>
          <DialogTitle>Não consegui copiar sozinho</DialogTitle>
          <DialogDescription>O texto está selecionado: copie à mão com Ctrl+C ou Cmd+C.</DialogDescription>
        </DialogHeader>
        <Input ref={field} readOnly value={text} aria-label="Texto para copiar à mão" onFocus={(e) => e.currentTarget.select()} className="h-11 font-mono text-sm sm:h-9" />
        <DialogFooter>
          <Button variant="outline" className="h-11 sm:h-9" onClick={onDismiss}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Botão compacto `/invite`: copia o comando; depois de copiar mostra o certo e "copiado". */
export function InviteCopyButton({ userId, gameNick }: { userId: string; gameNick: string }) {
  const { copied, copyInvite } = useInviteCopy();
  const done = copied(userId);
  const doneId = useId();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Copiar /invite de ${gameNick}`}
        aria-describedby={done ? doneId : undefined}
        onClick={() => void copyInvite(userId, gameNick)}
        className={cn("press h-11 gap-1.5 px-2.5 sm:h-8", done && "border-success text-success")}
      >
        {done ? <Check aria-hidden /> : <Copy aria-hidden />}
        {done ? "copiado" : "/invite"}
      </Button>
      {done && (
        <span id={doneId} className="sr-only">
          Já copiado para o chat do jogo
        </span>
      )}
    </>
  );
}

/**
 * Nome do alvo de cópia do nick: 44px de altura no celular; no desktop, uma linha com reticências. O nome
 * inteiro sai no `title`, e no celular quebra em vez de cortar.
 */
const NICK_COPY = "press inline-flex min-h-11 max-w-full items-center rounded-md px-1 -mx-1 text-left text-sm [overflow-wrap:anywhere] hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-0 sm:[overflow-wrap:normal]";

/** O nick do jogo, copiável sozinho; sem nick aprovado é só texto (o nome do Discord não se copia). */
export function NickCopy({ nick, gameNick, className }: { nick: string; gameNick: string | null; className?: string }) {
  const { copyNick } = useInviteCopy();
  if (!gameNick) return <span className={cn("inline-block max-w-full text-sm [overflow-wrap:anywhere] sm:truncate", className)}>{nick}</span>;
  return (
    <button
      type="button"
      title={`${gameNick} · copiar o nick para colar no jogo`}
      aria-label={`Copiar o nick ${gameNick}`}
      onClick={() => void copyNick(gameNick)}
      className={cn(NICK_COPY, "sm:truncate", className)}
    >
      <span className="min-w-0 underline decoration-muted-foreground/60 decoration-dashed underline-offset-4 sm:truncate">{gameNick}</span>
    </button>
  );
}

/** Quem não tem nick aprovado: o motivo fica visível em pouco espaço e explicado para leitor de tela. */
export function NoNickNote() {
  return (
    <span className="text-xs text-muted-foreground" title="Sem nick aprovado: o /invite não sai.">
      <span>sem nick</span>
      <span className="sr-only">. Sem nick aprovado, o /invite não sai: a pessoa precisa registrar o nick do jogo antes.</span>
    </span>
  );
}
