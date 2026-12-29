import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, KeyRound } from "lucide-react";
import { Link, useBlocker, useLocation, useSearchParams } from "react-router";
import { api, errorText } from "@/api/http";
import { useCurrentUser } from "@/auth/AuthProvider";
import { EmptyState, PageHeader } from "@/components/display";
import { AccessConfirm } from "@/components/access/AccessConfirm";
import { AccessDetail } from "@/components/access/AccessDetail";
import { AccessList } from "@/components/access/AccessList";
import { personName, searchPeople, type AccessPerson } from "@/lib/access";
import { cn } from "@/lib/utils";

/**
 * Acessos (TASK-052.03): a tela que troca a antiga Papéis. Lista de pessoas à esquerda, a pessoa aberta à direita
 * (`?pessoa=<id>`). Só admin chega aqui: a rota confere `read UserRole`, e a API confere de novo em cada gravação.
 */
export function AdminAccess() {
  const { user: me } = useCurrentUser();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const selectedId = params.get("pessoa");
  const [people, setPeople] = useState<AccessPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [dirty, setDirty] = useState(false);

  const load = useCallback(() => {
    api<{ users: AccessPerson[] }>("/api/admin/users")
      .then((data) => {
        setPeople(data.users);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e, "Não foi possível carregar as pessoas.")));
  }, []);
  useEffect(load, [load]);
  const refocusRef = useRef(false);

  // Mudança não salva: sair da tela ou trocar de pessoa passa por aqui (AC3). A troca é uma navegação para a mesma
  // rota com outra `?pessoa`, então a diferença entre os dois textos é só o caminho.
  const blocker = useBlocker(dirty);
  const blocked = blocker.state === "blocked" ? blocker : null;
  const switching = blocked !== null && blocked.location.pathname === pathname;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const selectedPerson = people?.find((p) => p.id === selectedId) ?? null;
  const adminCount = people?.filter((p) => p.roles.includes("admin")).length ?? 0;
  const visible = people ? searchPeople(people, query) : null;
  const hrefFor = (id: string) => `${pathname}?pessoa=${id}`;

  return (
    <>
      <PageHeader
        title="Acessos"
        description="Escolha uma pessoa e marque o que ela pode fazer no painel. Admin tem acesso total e é o único que concede ou tira permissões."
      />
      <div className="grid items-start gap-4 md:grid-cols-[18rem_1fr] lg:grid-cols-[22rem_1fr]">
        <div className={cn("md:sticky md:top-20", selectedId && "hidden md:block")}>
          <AccessList
            people={visible}
            error={error}
            query={query}
            onQuery={setQuery}
            selectedId={selectedId}
            meId={me.id}
            hrefFor={hrefFor}
            onRetry={load}
            totalPeople={people?.length ?? 0}
          />
        </div>

        <div className={cn("min-w-0", !selectedId && "hidden md:block")}>
          {selectedId && (
            <Link to={pathname} className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground md:hidden">
              <ArrowLeft className="size-4" aria-hidden />
              Pessoas
            </Link>
          )}
          {!selectedId && (
            <EmptyState icon={<KeyRound />} title="Escolha uma pessoa" description="Na lista ao lado, abra quem você quer ajustar. O que ela pode fazer aparece aqui." />
          )}
          {selectedId && !people && !error && <p role="status" className="text-sm text-muted-foreground">Carregando a pessoa…</p>}
          {selectedId && people && !selectedPerson && (
            <EmptyState icon={<KeyRound />} title="Essa pessoa não está na lista." description="Volte para a lista e escolha outra." />
          )}
          {selectedPerson && (
            <AccessDetail
              // Remonta quando o servidor muda a pessoa: o rascunho nunca fica com um estado velho.
              key={`${selectedPerson.id}:${selectedPerson.roles.join(",")}:${selectedPerson.capabilities.join(",")}`}
              person={selectedPerson}
              adminCount={adminCount}
              isMe={selectedPerson.id === me.id}
              onDirtyChange={setDirty}
              onChanged={() => {
                refocusRef.current = true;
                load();
              }}
              refocusRef={refocusRef}
            />
          )}
        </div>
      </div>

      <AccessConfirm
        open={blocked !== null}
        title={switching ? "Trocar de pessoa sem salvar?" : "Sair sem salvar?"}
        description={
          switching
            ? `As caixas marcadas em ${selectedPerson ? personName(selectedPerson) : "esta pessoa"} ainda não foram salvas. Se trocar agora, elas se perdem.`
            : "As caixas marcadas ainda não foram salvas. Se sair agora, elas se perdem."
        }
        cancelLabel="Continuar editando"
        confirmLabel={switching ? "Trocar e descartar" : "Sair e descartar"}
        destructive
        onConfirm={() => blocked?.proceed?.()}
        onCancel={() => blocked?.reset?.()}
      />
    </>
  );
}
