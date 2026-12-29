import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { MoreHorizontal, Pencil, Plus, Search, ShieldBan, UserPlus, UserX, X } from "lucide-react";
import { toast } from "sonner";
import type { BlacklistEntryView } from "@albion-hub/shared";
import { fetchBlacklistEntry, fetchBlacklistPage, type BlacklistPage } from "@/api/blacklist";
import { EmptyState, PageHeader, Pill } from "@/components/display";
import { BlacklistEntryDialog, type BlacklistDialogTarget } from "@/components/BlacklistEntryDialog";
import { BlacklistRemoveDialog } from "@/components/BlacklistRemoveDialog";
import { ListError, ListSkeleton, MoreError, PagedFooter } from "@/components/paged-list";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { errorText } from "@/api/http";
import { draftFromEntry, identifierLabel, listKey, type BlacklistDraft, type BlacklistStatusFilter } from "@/lib/blacklist";
import { formatDateTime } from "@/lib/format";
import { usePagedList, type PagedPage } from "@/lib/use-paged-list";
import { cn } from "@/lib/utils";

const LOAD_ERROR = "Não foi possível carregar a blacklist.";
const MORE_ERROR = "Não foi possível carregar mais entradas.";

const STATUS_LABEL: Record<BlacklistStatusFilter, string> = { active: "Na lista", removed: "Fora da lista", all: "Todos" };
const STATUSES: BlacklistStatusFilter[] = ["active", "removed", "all"];
const EMPTY_DRAFT: BlacklistDraft = { displayName: "", publicText: "", internalNote: "", identifiers: [] };

/** Uma página da lista para a chave da busca e do filtro. Função de módulo: a carga roda só quando a chave muda. */
const fetchEntriesPage = (key: string, options: { cursor?: string | null; signal: AbortSignal }): Promise<PagedPage<BlacklistEntryView>> =>
  fetchBlacklistPage(key, { cursor: options.cursor, signal: options.signal }).then((page: BlacklistPage) => ({ items: page.entries, nextCursor: page.nextCursor }));

/** O que está aberto agora. */
type ModalBody = { kind: "create"; draft: BlacklistDraft } | { kind: "edit"; entry: BlacklistEntryView } | { kind: "remove"; entry: BlacklistEntryView };
/** `key` muda a cada abertura, para o diálogo nascer limpo mesmo quando a entrada é a mesma. */
type Modal = ModalBody & { key: number };
let modalSeq = 0;

const rowSelector = (id: string) => `[data-blacklist-actions="${id}"]`;

/** Rascunho de adicionar de novo: os dados da entrada tirada, com os identificadores que ela tinha. */
function draftFromRemoved(entry: BlacklistEntryView): BlacklistDraft {
  return { ...draftFromEntry(entry), identifiers: entry.identifiers.map((i) => ({ kind: i.kind, value: i.value })) };
}

/**
 * Blacklist de pessoas (TASK-114.02, BL3, BL4, BL7 e BL8). Só staff e admin, pela regra `read` em `Blacklist`.
 * A lista é a mesma da API: busca, filtro e paginação vão na query, e nada é filtrado aqui. Quem entra aqui vem
 * de um banimento (ou foi adicionado à mão) e aparece na busca por qualquer identificador. Tirar não apaga: a
 * entrada vai para "Fora da lista", com quem tirou e quando.
 */
export function AdminBlacklist() {
  const location = useLocation();
  const navigate = useNavigate();
  // Vindo de "Adicionar à blacklist" na linha de um membro: abre o cadastro já com o nick, @ e ids que o painel conhece.
  const [modal, setModal] = useState<Modal | null>(() => {
    const prefill = (location.state as { prefill?: BlacklistDraft } | null)?.prefill;
    return prefill ? { key: ++modalSeq, kind: "create", draft: prefill } : null;
  });
  const [pending, setPending] = useState<BlacklistDraft | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<BlacklistStatusFilter>("active");
  const debouncedQ = useDebounced(q.trim());
  const key = listKey({ q: debouncedQ, status });

  const { current, loadingMore, loadMore, retry } = usePagedList<BlacklistEntryView>({
    key,
    fetchPage: fetchEntriesPage,
    loadError: LOAD_ERROR,
    moreError: MORE_ERROR,
  });

  // O rascunho do membro já foi usado: tira do histórico do navegador, para o F5 não reabrir o cadastro.
  const hasPrefill = !!(location.state as { prefill?: unknown } | null)?.prefill;
  useEffect(() => {
    if (hasPrefill) void navigate(location.pathname, { replace: true, state: null });
  }, [hasPrefill, location.pathname, navigate]);

  const open = (next: ModalBody) => setModal({ ...next, key: ++modalSeq });

  /** Conflito de identificador: guarda o rascunho e leva até a entrada que já o tem. Nada do que foi digitado se perde. */
  async function openExisting(entryId: string, draft: BlacklistDraft) {
    setPending(draft);
    setModal(null);
    try {
      const { entry } = await fetchBlacklistEntry(entryId);
      open({ kind: "edit", entry });
    } catch (e) {
      toast.error(errorText(e, "Não foi possível abrir a entrada."));
    }
  }

  const resume = () => {
    if (!pending) return;
    open({ kind: "create", draft: pending });
    setPending(null);
  };

  const filtered = q.trim() !== "" || status !== "active";
  const selectorFor = modal && modal.kind !== "create" ? rowSelector(modal.entry.id) : "[data-blacklist-add]";

  return (
    <>
      <PageHeader
        title="Blacklist"
        description="Pessoas que a comunidade já teve problema. A lista avisa a staff e não bloqueia ninguém: quem bloqueia é o banimento."
        action={
          <Button type="button" className="press min-h-11 md:h-9 md:min-h-9" data-blacklist-add onClick={() => open({ kind: "create", draft: EMPTY_DRAFT })}>
            <Plus />
            Adicionar pessoa
          </Button>
        }
      />

      {pending && !modal && (
        <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
          <span className="min-w-0">
            Você tinha um cadastro em andamento: <span className="font-medium break-words">{pending.displayName || "sem nome"}</span>.
          </span>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="press min-h-11 md:h-9 md:min-h-9" onClick={resume}>
              Retomar cadastro
            </Button>
            <Button type="button" variant="ghost" className="press min-h-11 md:h-9 md:min-h-9" onClick={() => setPending(null)}>
              Descartar
            </Button>
          </div>
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="relative min-w-0 md:max-w-md md:flex-1">
          <label htmlFor="blacklist-busca" className="sr-only">
            Buscar na blacklist
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="blacklist-busca"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Nome, @, id do Discord ou id no Albion"
            className="h-11 pl-9 md:h-9"
            maxLength={100}
            autoComplete="off"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              aria-label="Limpar busca"
              className="press absolute top-1/2 right-1 grid size-9 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:text-foreground md:size-8"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>
        <div role="group" aria-label="Mostrar" className="flex gap-1 rounded-lg border bg-muted/40 p-1">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={cn(
                "press min-h-11 flex-1 rounded-md px-3 text-sm font-medium md:min-h-8 md:flex-none",
                status === s ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {STATUS_LABEL[s]}
            </button>
          ))}
        </div>
      </div>

      <section aria-labelledby="blacklist-lista-titulo" className="min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
          <h2 id="blacklist-lista-titulo" className="text-lg font-semibold">
            {STATUS_LABEL[status]}
          </h2>
          {debouncedQ && <span className="text-xs text-muted-foreground">buscando por "{debouncedQ}"</span>}
        </div>
        <Content
          current={current}
          filtered={filtered}
          query={debouncedQ}
          loadingMore={loadingMore}
          onRetry={retry}
          onClear={() => {
            setQ("");
            setStatus("active");
          }}
          onMore={loadMore}
          onAdd={() => open({ kind: "create", draft: EMPTY_DRAFT })}
          onEdit={(entry) => open({ kind: "edit", entry })}
          onRemove={(entry) => open({ kind: "remove", entry })}
          onReadd={(entry) => open({ kind: "create", draft: draftFromRemoved(entry) })}
        />
      </section>

      {modal && modal.kind !== "remove" && (
        <BlacklistEntryDialog
          key={modal.key}
          target={toTarget(modal)}
          returnFocusSelector={selectorFor}
          onClose={() => setModal(null)}
          onOpenExisting={(id, draft) => void openExisting(id, draft)}
          onSaved={(entry, mode) => {
            setModal(null);
            setPending(null);
            toast.success(mode === "created" ? `${entry.displayName} entrou na blacklist.` : `${entry.displayName} foi atualizada.`);
            retry();
          }}
        />
      )}

      {modal && modal.kind === "remove" && (
        <BlacklistRemoveDialog
          key={modal.key}
          entry={modal.entry}
          returnFocusSelector={selectorFor}
          onClose={() => setModal(null)}
          onRemoved={() => {
            const name = modal.entry.displayName;
            setModal(null);
            toast.success(`${name} saiu da blacklist.`);
            retry();
          }}
        />
      )}
    </>
  );
}

function toTarget(modal: ModalBody & { kind: "create" | "edit" }): BlacklistDialogTarget {
  return modal.kind === "create" ? { mode: "create", draft: modal.draft } : { mode: "edit", entry: modal.entry };
}

/** Espera o usuário parar de digitar antes de ir ao servidor. Mesmo intervalo da lista de membros. */
function useDebounced<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function Content({
  current,
  filtered,
  query,
  loadingMore,
  onRetry,
  onClear,
  onMore,
  onAdd,
  onEdit,
  onRemove,
  onReadd,
}: {
  current: { items: BlacklistEntryView[]; nextCursor: string | null; error: string | null; moreError: string | null } | null;
  filtered: boolean;
  query: string;
  loadingMore: boolean;
  onRetry: () => void;
  onClear: () => void;
  onMore: () => void;
  onAdd: () => void;
  onEdit: (entry: BlacklistEntryView) => void;
  onRemove: (entry: BlacklistEntryView) => void;
  onReadd: (entry: BlacklistEntryView) => void;
}) {
  if (!current) return <ListSkeleton label="Carregando a blacklist" />;
  if (current.error) return <ListError message={current.error} onRetry={onRetry} onClear={filtered ? onClear : undefined} />;

  if (current.items.length === 0) {
    if (query) {
      return (
        <div className="p-5">
          <EmptyState
            icon={<Search />}
            title={`Nenhuma entrada para "${query}".`}
            description="A busca olha nome, apelido, @, id do Discord e id no Albion. Tente outro identificador ou tire o filtro."
            action={
              <Button variant="outline" className="press min-h-11 md:h-9 md:min-h-9" onClick={onClear}>
                Limpar busca e filtro
              </Button>
            }
          />
        </div>
      );
    }
    return (
      <div className="p-5">
        {/* Vazio com um próximo passo, nunca um painel em branco (revenue-centric-design). */}
        <EmptyState
          icon={<ShieldBan />}
          title="Ninguém nesta lista."
          description="Quando alguém for banido, a entrada aparece aqui sozinha. Também dá para adicionar uma pessoa de fora."
          action={
            <Button className="press min-h-11 md:h-9 md:min-h-9" onClick={onAdd}>
              <UserPlus />
              Adicionar pessoa
            </Button>
          }
        />
      </div>
    );
  }

  const count = current.items.length;
  return (
    <>
      <ul className="divide-y" aria-label="Entradas da blacklist">
        {current.items.map((entry) => (
          <EntryRow key={entry.id} entry={entry} onEdit={() => onEdit(entry)} onRemove={() => onRemove(entry)} onReadd={() => onReadd(entry)} />
        ))}
      </ul>
      {current.moreError && <MoreError message={current.moreError} onRetry={onMore} loading={loadingMore} />}
      <PagedFooter
        countText={`${count} ${count === 1 ? "entrada" : "entradas"}${current.nextCursor ? " carregadas" : " no total"}`}
        hasMore={!!current.nextCursor}
        loadingMore={loadingMore}
        loadingText="Carregando mais entradas"
        onMore={onMore}
      />
    </>
  );
}

/** Uma entrada: nome, identificadores, mural, nota, quando e quem colocou. Fora da lista, quem tirou e quando. */
function EntryRow({ entry, onEdit, onRemove, onReadd }: { entry: BlacklistEntryView; onEdit: () => void; onRemove: () => void; onReadd: () => void }) {
  return (
    <li id={`entrada-${entry.id}`} className="flex items-start gap-3 px-4 py-4 md:px-5">
      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 font-semibold break-words [overflow-wrap:anywhere]">{entry.displayName}</h3>
          {entry.origin === "ban" && <Pill tone="destructive" icon={<UserX />}>Veio de banimento</Pill>}
          {!entry.active && <Pill tone="neutral">Fora da lista</Pill>}
        </div>

        <ul aria-label={`Identificadores de ${entry.displayName}`} className="flex flex-wrap gap-1.5">
          {entry.identifiers.map((i) => (
            <li key={i.id} className="max-w-full rounded-md bg-muted px-2 py-0.5 text-xs break-all">
              <span className="text-muted-foreground">{identifierLabel(i.kind)}: </span>
              <span className="font-medium">{i.value}</span>
            </li>
          ))}
        </ul>

        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Texto do mural</dt>
            <dd className="line-clamp-4 break-words [overflow-wrap:anywhere]">{entry.publicText ?? <span className="text-muted-foreground">Sem texto no mural</span>}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Nota interna (só a staff)</dt>
            <dd className="line-clamp-3 break-words [overflow-wrap:anywhere]">{entry.internalNote ?? <span className="text-muted-foreground">Sem nota</span>}</dd>
          </div>
        </dl>

        <p className="num text-xs text-muted-foreground">
          Desde {formatDateTime(entry.createdAt)}, colocada por {entry.createdBy?.name ?? "alguém que já saiu do painel"}
        </p>
        {!entry.active && entry.removedAt && (
          <p className="num text-xs text-muted-foreground">
            Tirada em {formatDateTime(entry.removedAt)} por {entry.removedBy?.name ?? "alguém que já saiu do painel"}
          </p>
        )}
      </div>

      <EntryActions entry={entry} onEdit={onEdit} onRemove={onRemove} onReadd={onReadd} />
    </li>
  );
}

/** Ações da linha num menu (SS6): a convenção das telas de gestão. Alvo de 44px no celular. */
function EntryActions({ entry, onEdit, onRemove, onReadd }: { entry: BlacklistEntryView; onEdit: () => void; onRemove: () => void; onReadd: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="press size-11 shrink-0 md:size-9" aria-label={`Ações de ${entry.displayName}`} data-blacklist-actions={entry.id}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel className="truncate">{entry.displayName}</DropdownMenuLabel>
        {entry.active ? (
          <>
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil />
              Editar
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              <UserX />
              Tirar da blacklist
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem onSelect={onReadd}>
            <UserPlus />
            Adicionar de novo
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
