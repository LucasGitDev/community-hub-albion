import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Download, Loader2, Receipt, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { fetchEventBoard } from "@/api/events";
import { errorText } from "@/api/http";
import { downloadGuildLedgerCsv, fetchGuildLedgerPage, type GuildLedgerRowView } from "@/api/guild-ledger";
import { EmptyState, PageHeader, Panel } from "@/components/display";
import { LedgerTable } from "@/components/ledger";
import { GuildLedgerEntryDialog } from "@/components/GuildLedgerEntryDialog";
import { GuildLedgerFilters, type EventoEscolhido, type PessoaEscolhida } from "@/components/GuildLedgerFilters";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { contarFiltros, filtrosDaUrl, filtrosParaQuery, type FiltrosExtrato } from "@/lib/guild-ledger-filters";

/** Resposta da carga atual, marcada com a query que a pediu: resposta de filtro antigo nunca entra na tela. */
interface Carga {
  chave: string;
  entries: GuildLedgerRowView[];
  nextCursor: string | null;
  erro: string | null;
  erroMais: string | null;
}

const DESTAQUE_MS = 2500;

/**
 * Extrato da guilda (TASK-099): todos os lançamentos de prata e Buffunfa, do mais novo para o mais antigo.
 * Só leitura. Os filtros vivem na URL (mesmos nomes da API), então recarregar, voltar e compartilhar o link
 * mantêm o recorte. Não há total somado entre moedas.
 */
export function StaffGuildLedger() {
  const [params, setParams] = useSearchParams();
  const filtros = useMemo(() => filtrosDaUrl(params), [params]);
  const query = filtrosParaQuery(filtros);
  const chave = query.toString();
  const temFiltro = contarFiltros(filtros) > 0;

  const [carga, setCarga] = useState<Carga | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [maisCarregando, setMaisCarregando] = useState(false);
  const [baixando, setBaixando] = useState(false);
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const [destaque, setDestaque] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<string | null>(null);
  const [pessoaEscolhida, setPessoaEscolhida] = useState<PessoaEscolhida | null>(null);
  const [eventoEscolhido, setEventoEscolhido] = useState<EventoEscolhido | null>(null);
  const maisRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Carga da primeira página. Cada filtro novo cancela a anterior; a resposta só vale para a chave dela.
  useEffect(() => {
    const controle = new AbortController();
    fetchGuildLedgerPage(new URLSearchParams(chave), { signal: controle.signal })
      .then((page) => setCarga({ chave, entries: page.entries, nextCursor: page.nextCursor, erro: null, erroMais: null }))
      .catch((e: unknown) => {
        if (controle.signal.aborted) return;
        setCarga({ chave, entries: [], nextCursor: null, erro: errorText(e, "Não foi possível carregar o extrato."), erroMais: null });
      });
    return () => {
      controle.abort();
      maisRef.current?.abort();
    };
  }, [chave, tentativa]);

  // Cancela o timer do destaque ao sair da tela.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  // Rola até o lançamento destacado. Movimento curto, e sem rolagem animada para quem pediu menos movimento.
  useEffect(() => {
    if (!destaque) return;
    const reduzir = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(`lancamento-${destaque}`)?.scrollIntoView({ block: "center", behavior: reduzir ? "auto" : "smooth" });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDestaque(null), DESTAQUE_MS);
  }, [destaque]);

  // Nome do evento quando ele vem da URL (link da Central ou do Acerto) e nenhuma linha ainda o mostrou.
  useEffect(() => {
    if (!filtros.evento || eventoEscolhido?.id === filtros.evento) return;
    let vivo = true;
    fetchEventBoard()
      .then((board) => {
        const achado = board.events.find((e) => e.id === filtros.evento);
        if (vivo && achado) setEventoEscolhido({ id: achado.id, name: achado.name, code: achado.code });
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [filtros.evento, eventoEscolhido?.id]);

  const atual = carga?.chave === chave ? carga : null;

  function mudar(patch: Partial<FiltrosExtrato>) {
    setParams(filtrosParaQuery({ ...filtros, ...patch }));
  }

  function limpar() {
    setPessoaEscolhida(null);
    setEventoEscolhido(null);
    setParams(new URLSearchParams());
  }

  function tentarDeNovo() {
    setCarga(null);
    setTentativa((n) => n + 1);
  }

  async function carregarMais() {
    if (!atual?.nextCursor || maisCarregando) return;
    const alvo = chave;
    const controle = new AbortController();
    maisRef.current = controle;
    setMaisCarregando(true);
    try {
      const page = await fetchGuildLedgerPage(new URLSearchParams(alvo), { cursor: atual.nextCursor, signal: controle.signal });
      // Só o cursor avança; o que já está na tela fica (paginação é acúmulo, não troca).
      setCarga((prev) => (prev && prev.chave === alvo ? { ...prev, entries: [...prev.entries, ...page.entries], nextCursor: page.nextCursor, erroMais: null } : prev));
    } catch (e) {
      if (!controle.signal.aborted) {
        setCarga((prev) => (prev && prev.chave === alvo ? { ...prev, erroMais: errorText(e, "Não foi possível carregar mais lançamentos.") } : prev));
      }
    } finally {
      setMaisCarregando(false);
    }
  }

  function abrirLancamento(id: string) {
    if (atual?.entries.some((e) => e.id === id)) {
      setDetalhe(null);
      setDestaque(id);
      return;
    }
    setDetalhe(id);
  }

  async function exportar() {
    setBaixando(true);
    try {
      await downloadGuildLedgerCsv(query);
    } catch (e) {
      toast.error(errorText(e, "Não foi possível baixar o CSV."));
    } finally {
      setBaixando(false);
    }
  }

  // Nome da pessoa: o escolhido na busca, ou o que a própria lista já mostrou para esse id.
  const pessoa: PessoaEscolhida | null = filtros.pessoa
    ? pessoaEscolhida?.id === filtros.pessoa
      ? pessoaEscolhida
      : (atual?.entries.find((e) => e.person.id === filtros.pessoa)?.person ?? { id: filtros.pessoa, name: "Pessoa escolhida" })
    : null;
  const doExtrato = atual?.entries.find((e) => e.event?.id === filtros.evento)?.event;
  const evento: EventoEscolhido | null = filtros.evento
    ? eventoEscolhido?.id === filtros.evento
      ? eventoEscolhido
      : (doExtrato ?? { id: filtros.evento, name: "Evento escolhido", code: "" })
    : null;

  const podeExportar = !!atual && !atual.erro && atual.entries.length > 0 && !baixando;

  return (
    <>
      <PageHeader
        title="Extrato da guilda"
        description="Todos os lançamentos de prata e Buffunfa, do mais novo para o mais antigo. Só leitura: ajuste é feito pela manutenção."
        action={
          <Button type="button" variant="outline" className="press min-h-11 md:min-h-9" onClick={() => void exportar()} disabled={!podeExportar}>
            {baixando ? <Loader2 className="animate-spin" /> : <Download />}
            {baixando ? "Baixando…" : "Exportar CSV"}
          </Button>
        }
      />

      <div className="space-y-4">
        <GuildLedgerFilters
          filtros={filtros}
          onChange={mudar}
          onClear={limpar}
          pessoa={pessoa}
          evento={evento}
          onPickPessoa={(p) => {
            setPessoaEscolhida(p);
            mudar({ pessoa: p?.id ?? null });
          }}
          onPickEvento={(e) => {
            setEventoEscolhido(e);
            mudar({ evento: e?.id ?? null });
          }}
          expanded={filtrosAbertos}
          onToggle={() => setFiltrosAbertos((aberto) => !aberto)}
        />

        <Panel title="Lançamentos" titleId="guild-ledger-title" className="overflow-hidden">
          <Conteudo
            atual={atual}
            temFiltro={temFiltro}
            destaque={destaque}
            maisCarregando={maisCarregando}
            onRetry={tentarDeNovo}
            onLimpar={limpar}
            onMais={() => void carregarMais()}
            onOpenEntry={abrirLancamento}
          />
        </Panel>
      </div>

      <GuildLedgerEntryDialog entryId={detalhe} onClose={() => setDetalhe(null)} onOpenEntry={abrirLancamento} />
    </>
  );
}

function Conteudo({
  atual,
  temFiltro,
  destaque,
  maisCarregando,
  onRetry,
  onLimpar,
  onMais,
  onOpenEntry,
}: {
  atual: Carga | null;
  temFiltro: boolean;
  destaque: string | null;
  maisCarregando: boolean;
  onRetry: () => void;
  onLimpar: () => void;
  onMais: () => void;
  onOpenEntry: (id: string) => void;
}) {
  if (!atual) return <Esqueleto />;

  if (atual.erro) {
    // Erro de filtro (parâmetro inválido na URL) traz a mensagem da API e a saída "Limpar filtros".
    return (
      <div className="space-y-3 p-6 text-center">
        <p role="alert" className="text-sm text-destructive">
          {atual.erro}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="outline" className="press min-h-11 md:min-h-9" onClick={onRetry}>
            <RefreshCw />
            Tentar de novo
          </Button>
          {temFiltro && (
            <Button variant="ghost" className="press min-h-11 md:min-h-9" onClick={onLimpar}>
              Limpar filtros
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (atual.entries.length === 0) {
    return temFiltro ? (
      <div className="p-5">
        <EmptyState
          icon={<Receipt />}
          title="Nenhum lançamento com esses filtros."
          description="Tire um filtro ou troque o período para ver mais."
          action={
            <Button variant="outline" className="press min-h-11 md:min-h-9" onClick={onLimpar}>
              Limpar filtros
            </Button>
          }
        />
      </div>
    ) : (
      <div className="p-5">
        <EmptyState icon={<Receipt />} title="Nenhum lançamento ainda." description="Cada movimento de prata e Buffunfa da guilda aparece aqui, do mais novo para o mais antigo." />
      </div>
    );
  }

  const quantidade = atual.entries.length;
  return (
    <>
      <LedgerTable entries={atual.entries} showAuthor guild={{ highlightId: destaque, onOpenEntry }} />
      {atual.erroMais && (
        <div className="flex flex-wrap items-center gap-3 border-t border-destructive/40 bg-destructive/10 px-5 py-2.5 text-xs text-destructive">
          <span role="alert" className="min-w-0 flex-1">
            {atual.erroMais}
          </span>
          <Button variant="outline" size="sm" className="press min-h-11 md:min-h-8" onClick={onMais} disabled={maisCarregando}>
            <RefreshCw />
            Tentar de novo
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground">
        <span className="num">
          {quantidade} {quantidade === 1 ? "lançamento" : "lançamentos"}
          {atual.nextCursor ? " carregados" : " no total"}
        </span>
        {atual.nextCursor && (
          <Button variant="outline" size="sm" className="press min-h-11 md:min-h-8" onClick={onMais} disabled={maisCarregando}>
            {maisCarregando && <Loader2 className="animate-spin" />}
            {maisCarregando ? "Carregando…" : "Carregar mais"}
          </Button>
        )}
      </div>
    </>
  );
}

function Esqueleto() {
  return (
    <div className="divide-y" aria-busy aria-label="Carregando lançamentos">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex items-center justify-between gap-6 px-5 py-3.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-20" />
        </div>
      ))}
    </div>
  );
}
