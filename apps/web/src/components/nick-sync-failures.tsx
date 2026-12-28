import { NICK_SYNC_ACTION_LABELS, type NickSyncFailureItem, type NickSyncFailurePerson } from "@albion-hub/shared";
import { CircleAlert, Loader2, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/display";
import { Button } from "@/components/ui/button";
import { waitingFor } from "@/lib/format";
import { listNickSyncFailures, retryNickSync } from "@/nick/api";

/** Cabeçalho da fila de pedidos (na página): foco de reserva quando a última pendência some. */
export const NICK_QUEUE_HEADING_ID = "fila-nick-titulo";

type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; people: NickSyncFailurePerson[] };

const nameOf = (p: NickSyncFailurePerson) => p.displayName || p.discordUsername;

/** "Apelido (motivo); Cargo Membro (motivo)": a frase que o leitor de tela anuncia depois de uma tentativa. */
function describeMissing(items: NickSyncFailureItem[]): string {
  return items.map((i) => `${NICK_SYNC_ACTION_LABELS[i.action]} (${i.reasonMessage})`).join("; ");
}

/**
 * Seção "Não aplicado no Discord" (TASK-106). A aprovação já vale; aqui a staff vê o que o Discord recusou e tenta de
 * novo sem decidir o pedido outra vez. Só aparece quando há pendência. Falha ao carregar não derruba a fila de pedidos
 * (é outra requisição), e a seção tem o próprio botão de recarregar.
 */
export function NickSyncFailures() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [rowError, setRowError] = useState<Record<string, string>>({});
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
          if (!signal?.cancelled) setState({ status: "error", message: e instanceof Error ? e.message : "Erro ao carregar as pendências." });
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
    const name = nameOf(person);

    retryNickSync(person.userId)
      .then((left) => {
        if (left) {
          commit(peopleRef.current.map((p) => (p.userId === person.userId ? left : p)));
          setAnnouncement(`Ainda não aplicado para ${name}: ${describeMissing(left.items)}.`);
          return;
        }
        // Deu certo: a pessoa sai da lista. O foco vai para a próxima pendência, ou para o cabeçalho da fila.
        const list = peopleRef.current;
        const index = list.findIndex((p) => p.userId === person.userId);
        const next = list[index + 1] ?? list[index - 1];
        commit(list.filter((p) => p.userId !== person.userId));
        toast.success("Aplicado no Discord", { description: `${name}: nada mais falta para essa pessoa.` });
        setAnnouncement(`Aplicado no Discord para ${name}.`);
        if (next) buttons.current.get(next.userId)?.focus();
        else document.getElementById(NICK_QUEUE_HEADING_ID)?.focus();
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : "Não foi possível tentar agora. Tente de novo.";
        setRowError((prev) => ({ ...prev, [person.userId]: message }));
        setAnnouncement(`Não foi possível tentar de novo para ${name}: ${message}`);
      })
      .finally(() => {
        inFlight.current.delete(person.userId);
        setBusy((prev) => omitSet(prev, person.userId));
      });
  }

  // Leitor de tela ouve o resultado de cada tentativa nesta região, independente de a seção ainda existir.
  const live = (
    <p role="status" aria-live="polite" className="sr-only">
      {announcement}
    </p>
  );

  if (state.status === "loading") return live;

  if (state.status === "error") {
    return (
      <section aria-labelledby="nick-sync-titulo" className="mb-6 rounded-xl border border-destructive/40 bg-destructive/10 p-4">
        <h2 id="nick-sync-titulo" className="text-base font-semibold">
          Não deu para carregar o que falta no Discord
        </h2>
        <p className="mt-1 text-sm">{state.message}</p>
        <Button variant="outline" className="mt-3 min-h-11 w-full sm:w-auto" onClick={reload}>
          Carregar de novo
        </Button>
        {live}
      </section>
    );
  }

  const { people } = state;
  if (people.length === 0) return live;

  return (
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
          return (
            <li key={p.userId} className="grid gap-x-4 gap-y-3 px-4 py-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] lg:items-center">
              <div className="min-w-0">
                <p className="font-medium [overflow-wrap:anywhere]">{nameOf(p)}</p>
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">@{p.discordUsername}</p>
                {p.gameNick && <p className="mt-1 text-xs text-muted-foreground">Apelido vigente: <span className="text-foreground">{p.gameNick}</span></p>}
              </div>

              <ul className="min-w-0 space-y-2">
                {p.items.map((item) => (
                  <li key={item.action} className="flex flex-wrap items-start gap-x-2 gap-y-1">
                    <Pill tone="warning">{NICK_SYNC_ACTION_LABELS[item.action]}</Pill>
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{item.reasonMessage}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.attempts === 1 ? "1 tentativa" : `${item.attempts} tentativas`} · {waitingFor(item.lastAttemptAt)}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="flex flex-col gap-1.5 lg:items-end">
                <Button
                  ref={(el) => {
                    if (el) buttons.current.set(p.userId, el);
                    else buttons.current.delete(p.userId);
                  }}
                  variant="outline"
                  className="min-h-11 w-full lg:min-h-9 lg:w-auto"
                  disabled={isBusy}
                  aria-busy={isBusy}
                  onClick={() => tentar(p)}
                >
                  {isBusy ? <Loader2 className="motion-safe:animate-spin" /> : <RotateCcw />}
                  {isBusy ? "Tentando…" : "Tentar de novo"}
                </Button>
                {rowError[p.userId] && <p className="text-xs text-destructive">{rowError[p.userId]}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {live}
    </section>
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
