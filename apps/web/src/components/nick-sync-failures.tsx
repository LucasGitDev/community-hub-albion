import { NICK_SYNC_ACTION_LABELS, nickSyncPendingText, nickSyncResultsText, nickSyncSentence, type NickSyncFailurePerson, type NickSyncRetryResult } from "@albion-hub/shared";
import { CircleAlert, Loader2, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/display";
import { Button } from "@/components/ui/button";
import { waitingFor } from "@/lib/format";
import { listNickSyncFailures, retryNickSync } from "@/nick/api";

/** Cabeçalho da fila de pedidos (na página): foco de reserva quando a última pendência some. */
export const NICK_QUEUE_HEADING_ID = "fila-nick-titulo";

const MSG_FALHA_CARGA = "Não foi possível carregar as pendências. Verifique a conexão e tente de novo.";
const MSG_FALHA_TENTATIVA = "Não foi possível tentar agora. Verifique a conexão e tente de novo.";

type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; people: NickSyncFailurePerson[] };

const nameOf = (p: NickSyncFailurePerson) => p.displayName || p.discordUsername;

/**
 * Mensagem para a tela. Erro de rede do navegador chega em inglês ("Failed to fetch"), então vira a frase em português;
 * erro da API já vem em português e segue como está.
 */
function mensagemDe(e: unknown, fallback: string): string {
  if (e instanceof TypeError) return fallback;
  return e instanceof Error && e.message ? nickSyncSentence(e.message) : fallback;
}

/**
 * Seção "Não aplicado no Discord" (TASK-106). A aprovação já vale; aqui a staff vê o que o Discord recusou e tenta de
 * novo sem decidir o pedido outra vez. Só aparece quando há pendência. Falha ao carregar não derruba a fila de pedidos
 * (é outra requisição), e a seção tem o próprio botão de recarregar.
 *
 * Anúncio: a região `role="status"` fica sempre montada no mesmo lugar e diz só o que não tem toast. Sucesso e
 * "não aplicado" com resultado final são ditos pelo toast; pendência que sobrou e erro de tentativa são ditos aqui.
 */
export function NickSyncFailures() {
  const uid = useId();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [rowResults, setRowResults] = useState<Record<string, NickSyncRetryResult[]>>({});
  const [announcement, setAnnouncement] = useState("");
  // Espelho síncrono da lista e do envio: o clique duplo e o foco depois da remoção não esperam o re-render.
  const peopleRef = useRef<NickSyncFailurePerson[]>([]);
  const inFlight = useRef(new Set<string>());
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const commit = useCallback((people: NickSyncFailurePerson[]) => {
    peopleRef.current = people;
    setState({ status: "ready", people });
  }, []);

  const fetchPeople = useCallback(
    (signal?: { cancelled: boolean }) =>
      listNickSyncFailures()
        .then((people) => {
          if (!signal?.cancelled) commit(people);
        })
        .catch((e: unknown) => {
          if (!signal?.cancelled) setState({ status: "error", message: mensagemDe(e, MSG_FALHA_CARGA) });
        }),
    [commit],
  );

  // Carga inicial: o estado já nasce "loading", então o efeito só busca e responde de forma assíncrona.
  useEffect(() => {
    const signal = { cancelled: false };
    void fetchPeople(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [fetchPeople]);

  const reload = () => {
    setState({ status: "loading" });
    void fetchPeople();
  };

  function tentar(person: NickSyncFailurePerson) {
    if (inFlight.current.has(person.userId)) return;
    inFlight.current.add(person.userId);
    setBusy((prev) => new Set(prev).add(person.userId));
    setRowError((prev) => omit(prev, person.userId));
    setRowResults((prev) => omit(prev, person.userId));
    const name = nameOf(person);

    retryNickSync(person.userId)
      .then(({ person: left, results }) => {
        if (left) {
          // Ainda falta algo: a linha fica, com o resultado desta tentativa sob o botão.
          commit(peopleRef.current.map((p) => (p.userId === person.userId ? left : p)));
          setRowResults((prev) => ({ ...prev, [person.userId]: results }));
          setAnnouncement(`Ainda não aplicado para ${name}. ${nickSyncPendingText(left.items)}`);
          return;
        }
        // A pessoa sai da lista. Só diz "aplicado" se a passada inteira foi aplicada; banido e "nada a aplicar" saem no toast.
        const allApplied = results.every((r) => r.outcome === "applied");
        // Foco: só se estava neste botão. Quem já foi para outro lugar não é trazido de volta.
        const hadFocus = document.activeElement === buttons.current.get(person.userId);
        const list = peopleRef.current;
        const index = list.findIndex((p) => p.userId === person.userId);
        const next = list[index + 1] ?? list[index - 1];
        commit(list.filter((p) => p.userId !== person.userId));
        if (allApplied) toast.success("Aplicado no Discord", { description: `${name}. Nada mais falta para essa pessoa.` });
        else toast("Não aplicado no Discord", { description: `${name}. ${nickSyncResultsText(results)}` });
        setAnnouncement("");
        if (hadFocus) {
          if (next) buttons.current.get(next.userId)?.focus();
          else document.getElementById(NICK_QUEUE_HEADING_ID)?.focus();
        }
      })
      .catch((e: unknown) => {
        const message = mensagemDe(e, MSG_FALHA_TENTATIVA);
        setRowError((prev) => ({ ...prev, [person.userId]: message }));
        setAnnouncement(`Não foi possível tentar de novo para ${name}. ${nickSyncSentence(message)}`);
      })
      .finally(() => {
        inFlight.current.delete(person.userId);
        setBusy((prev) => omitSet(prev, person.userId));
      });
  }

  // Uma só região de anúncio, sempre montada na mesma posição (primeiro filho, fora de qualquer ramo): leitor de tela
  // ouve a mudança porque o elemento é o mesmo antes e depois de a seção sumir.
  const live = (
    <p role="status" aria-live="polite" data-nick-sync-live className="sr-only">
      {announcement}
    </p>
  );

  if (state.status === "loading") return <>{live}</>;

  if (state.status === "error") {
    return (
      <>
        {live}
        <section role="alert" aria-labelledby="nick-sync-erro" className="mb-6 rounded-xl border border-destructive/40 bg-destructive/10 p-4">
          <h2 id="nick-sync-erro" className="text-lg font-semibold">
            Não deu para carregar o que falta no Discord
          </h2>
          <p className="mt-1 text-sm">{state.message}</p>
          <Button variant="outline" className="mt-3 min-h-11 w-full sm:w-auto" onClick={reload}>
            Tentar de novo
          </Button>
        </section>
      </>
    );
  }

  const { people } = state;
  if (people.length === 0) return <>{live}</>;

  return (
    <>
      {live}
      <section aria-labelledby="nick-sync-titulo" className="mb-6 overflow-hidden rounded-xl border border-warning/35 bg-card">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <CircleAlert aria-hidden className="size-4 text-warning" />
            <h2 id="nick-sync-titulo" className="text-lg font-semibold">
              Não aplicado no Discord
            </h2>
            <Pill tone="warning">{people.length === 1 ? "1 pessoa" : `${people.length} pessoas`}</Pill>
          </div>
          <p className="text-sm text-muted-foreground">A aprovação vale. Falta só isto no Discord.</p>
        </header>
        <ul className="divide-y">
          {people.map((p) => {
            const isBusy = busy.has(p.userId);
            const resultadoId = `${uid}-resultado-${p.userId}`;
            const erroId = `${uid}-erro-${p.userId}`;
            const resultado = rowResults[p.userId] ? nickSyncResultsText(rowResults[p.userId]) : "";
            const erro = rowError[p.userId];
            const descritoPor = [resultado && resultadoId, erro && erroId].filter(Boolean).join(" ") || undefined;
            return (
              <li key={p.userId} className="grid gap-x-4 gap-y-3 px-4 py-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] lg:items-center">
                <div className="min-w-0">
                  <p className="font-medium [overflow-wrap:anywhere]">{nameOf(p)}</p>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">@{p.discordUsername}</p>
                  {p.gameNick && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Apelido vigente: <span className="text-foreground">{p.gameNick}</span>
                    </p>
                  )}
                </div>

                <ul className="min-w-0 space-y-3">
                  {p.items.map((item) => (
                    // Desktop: selo numa coluna fixa e o motivo alinhado à direita dele; tentativas e tempo sempre abaixo.
                    // Celular: uma coluna só, selo acima do texto.
                    <li key={item.action} className="grid gap-x-3 gap-y-1 lg:grid-cols-[8.5rem_minmax(0,1fr)]">
                      <div className="justify-self-start">
                        <Pill tone="warning">{NICK_SYNC_ACTION_LABELS[item.action]}</Pill>
                      </div>
                      <p className="min-w-0 text-sm [overflow-wrap:anywhere]">{item.reasonMessage}</p>
                      <p className="text-xs text-muted-foreground lg:col-start-2">
                        {item.attempts === 1 ? "1 tentativa" : `${item.attempts} tentativas`} · {waitingFor(item.lastAttemptAt)}
                      </p>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-col gap-1.5 lg:items-end">
                  {/* aria-disabled, não disabled: o botão continua focável durante a tentativa, então o foco não se perde. O envio único é a guarda em `tentar`. */}
                  <Button
                    ref={(el) => {
                      if (el) buttons.current.set(p.userId, el);
                      else buttons.current.delete(p.userId);
                    }}
                    variant="outline"
                    className="min-h-11 w-full aria-disabled:cursor-progress aria-disabled:opacity-60 aria-disabled:hover:bg-background aria-disabled:hover:text-foreground dark:aria-disabled:hover:bg-input/30 lg:min-h-9 lg:w-auto"
                    aria-disabled={isBusy || undefined}
                    aria-busy={isBusy || undefined}
                    aria-describedby={descritoPor}
                    onClick={() => {
                      if (!isBusy) tentar(p);
                    }}
                  >
                    {isBusy ? <Loader2 className="motion-safe:animate-spin" /> : <RotateCcw />}
                    {isBusy ? "Tentando…" : "Tentar de novo"}
                  </Button>
                  {resultado && (
                    <p id={resultadoId} className="text-xs text-muted-foreground lg:max-w-[16rem] lg:text-right">
                      {resultado}
                    </p>
                  )}
                  {erro && (
                    <p id={erroId} className="text-xs text-destructive">
                      {erro}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

function omitSet(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  next.delete(key);
  return next;
}
