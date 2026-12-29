import { ALBION_REGIONS } from "@albion-hub/shared";
import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { PageHeader, Pill, type Tone } from "@/components/display";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText } from "@/api/http";
import { listSettings, listSettingsOptions, saveSetting, type SettingItem, type SettingRow, type SettingSection, type SettingsOptions } from "@/api/settings";
import { cn } from "@/lib/utils";

const SECTIONS: { id: SettingSection; title: string }[] = [
  { id: "channels", title: "Canais" },
  { id: "voice", title: "Voz dos eventos" },
  { id: "members", title: "Membros" },
  { id: "albion", title: "Albion" },
];

const STATE_PILL: Record<SettingRow["state"], { tone: Tone; label: string }> = {
  configured: { tone: "success", label: "Configurado" },
  off: { tone: "neutral", label: "Desligado" },
  attention: { tone: "warning", label: "Precisa de atenção" },
};

/** Como o tipo aparece na frase de lista vazia. */
const TYPE_NOUN: Record<SettingRow["type"], string> = {
  text_channel: "canal de texto ou de anúncios",
  voice_channel: "canal de voz",
  category: "categoria",
  role: "cargo",
  emoji: "emoji",
  region: "região",
};

/** O que para de funcionar quando a configuração é limpa. Texto da tela, não da API. Toda linha tem o seu. */
const CLEAR_IMPACT: Record<string, string> = {
  DISCORD_STAFF_CHANNEL_ID: "A fila de nicks, o aviso de saque parado e o aviso da blacklist deixam de aparecer no Discord.",
  DISCORD_EVENTS_CHANNEL_ID: "A mensagem de inscrição dos eventos deixa de ser publicada. As que já estão no canal ficam lá.",
  DISCORD_TIMELINE_CHANNEL_ID: "A timeline deixa de registrar as operações no Discord.",
  DISCORD_BLACKLIST_CHANNEL_ID: "O mural da blacklist deixa de ser atualizado no Discord.",
  DISCORD_WAITING_VOICE_CHANNEL_ID: "O início e o fim de evento deixam de arrastar gente da sala de espera.",
  DISCORD_EVENT_CATEGORY_ID: "Novos eventos deixam de criar canal de voz.",
  DISCORD_MEMBER_ROLE_ID: "A aprovação de nick deixa de dar o cargo Membro.",
  DISCORD_BUFFUNFA_EMOJI_ID: "O bot volta a procurar o emoji pelo nome, ou criar um com a imagem padrão.",
  ALBION_REGION: "A conferência de nick na API do Albion fica desligada.",
};

const SAVED_LOCATION_NOTE = "As mensagens do mural que já estão no canal antigo ficam lá: apague-as à mão.";
const MANUAL_HELP =
  "O Discord não respondeu agora: a lista de nomes não está disponível. Digite o ID do item, com 17 a 20 números. Para copiar o ID no Discord: ative o modo desenvolvedor (Configurações do usuário, Avançado), clique com o botão direito no item e escolha Copiar ID.";

/**
 * Escolha por nome: combobox ARIA (`role=combobox` no campo, `listbox` com `option`). Setas movem, Enter e Tab
 * escolhem, Escape fecha. Sair do campo fecha a lista e nunca apaga a escolha. Sem Discord, vira campo de id.
 */
function ItemPicker({
  label,
  fieldId,
  items,
  value,
  onChange,
  noun,
}: {
  label: string;
  fieldId: string;
  items: SettingItem[] | null;
  value: string;
  onChange: (id: string) => void;
  noun: string;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // -1: ninguém destacado. Enter e Tab só escolhem o que o usuário destacou com as setas ou o mouse.
  const [active, setActive] = useState(-1);
  const current = items?.find((i) => i.id === value);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => i.name.toLowerCase().includes(q));
  }, [items, query]);
  const optionId = (index: number) => `${listId}-opt-${index}`;

  if (items === null) {
    return (
      <Input
        id={fieldId}
        aria-label={label}
        inputMode="numeric"
        placeholder="ID: 17 a 20 números"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
        className="h-9 w-72 num"
      />
    );
  }

  const choose = (item: SettingItem) => {
    onChange(item.id);
    setOpen(false);
    setQuery("");
  };

  const moveActive = (next: number) => {
    setActive(next);
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
  };

  const list: SettingItem[] = items;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setQuery("");
        setActive(Math.max(0, list.findIndex((i) => i.id === value)));
        return;
      }
      moveActive(Math.min(active + 1, matches.length - 1));
    } else if (e.key === "ArrowUp" && open) {
      e.preventDefault();
      moveActive(Math.max(active - 1, 0));
    } else if (e.key === "Enter" && open && matches[active]) {
      e.preventDefault();
      choose(matches[active]);
    } else if (e.key === "Tab" && open && matches[active]) {
      // Tab também escolhe: o foco sai com a escolha feita, sem preventDefault.
      choose(matches[active]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQuery("");
    }
  };

  const activeOption = open && matches[active] ? optionId(active) : undefined;

  return (
    <div className="relative w-72">
      <Input
        id={fieldId}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeOption}
        placeholder="Buscar pelo nome"
        value={open ? query : (current?.name ?? value)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onClick={() => {
          if (!open) {
            setOpen(true);
            setQuery("");
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setOpen(false);
          setQuery("");
        }}
        className="h-9"
      />
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
          {items.length === 0 && <li role="presentation" className="px-2 py-1.5 text-sm text-muted-foreground">Este servidor não tem nenhum {noun} para escolher.</li>}
          {items.length > 0 && matches.length === 0 && <li role="presentation" className="px-2 py-1.5 text-sm text-muted-foreground">Nenhum item com esse nome.</li>}
          {matches.map((item, index) => (
            <li
              key={item.id}
              id={optionId(index)}
              role="option"
              aria-selected={item.id === value}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(item)}
              className={cn("flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm", index === active && "bg-accent", item.id === value && "font-medium")}
            >
              <span className="truncate">{item.name}</span>
              <span className="num shrink-0 text-xs text-muted-foreground">{item.id}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SettingLine({
  row,
  items,
  onSaved,
}: {
  row: SettingRow;
  items: SettingItem[] | null;
  onSaved: () => void;
}) {
  const fieldId = `setting-${row.key}`;
  const [draft, setDraft] = useState(row.value ?? "");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [seenValue, setSeenValue] = useState(row.value);
  const [remoteChange, setRemoteChange] = useState<{ value: string | null } | null>(null);
  const dirty = draft !== (row.value ?? "");
  const pill = STATE_PILL[row.state];
  const isRegion = row.type === "region";
  const currentName = row.value ? (items?.find((i) => i.id === row.value)?.name ?? row.value) : null;

  // Valor gravado (ou vindo de outra aba) ajusta o rascunho durante o render, sem efeito. Sem edição local, o
  // rascunho acompanha. Com edição local, o rascunho fica e a linha avisa a mudança (não sobrescreve em silêncio).
  if (seenValue !== row.value) {
    setSeenValue(row.value);
    if (draft === (row.value ?? "")) {
      setRemoteChange(null);
    } else if (draft === (seenValue ?? "")) {
      setDraft(row.value ?? "");
      setRemoteChange(null);
    } else {
      setRemoteChange({ value: row.value });
    }
  }

  async function save(value: string | null) {
    if (busy) return;
    setBusy(value === null ? "clear" : "save");
    setError(null);
    try {
      const result = await saveSetting(row.key, value);
      setWarnings(result.warnings);
      if (value === null) toast.success(result.changed ? `${row.label} limpo` : `${row.label} já estava limpo`);
      else toast.success(result.changed ? `${row.label} salvo` : `${row.label} já estava assim`);
      onSaved();
    } catch (e) {
      // Falha mantém o escolhido: o rascunho segue na tela e a linha mostra o motivo.
      setError(errorText(e, "Não foi possível salvar. Tente de novo."));
    } finally {
      setBusy(null);
      // O controle focado pode sumir (Salvar fica desabilitado sem mudança): o foco volta ao campo da linha.
      document.getElementById(fieldId)?.focus();
    }
  }

  function onSave() {
    // Apagar o texto e salvar é o mesmo que limpar: passa pela mesma confirmação.
    if (draft === "") {
      setConfirmClear(true);
      return;
    }
    void save(draft);
  }

  const remoteName = remoteChange ? (remoteChange.value ? (items?.find((i) => i.id === remoteChange.value)?.name ?? remoteChange.value) : "nenhum") : null;

  return (
    <li className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p id={`${fieldId}-label`} className="font-medium">
            {row.label}
          </p>
          <Pill tone={pill.tone}>{pill.label}</Pill>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">{row.help}</p>
        {currentName && (
          <p className="mt-1 text-sm">
            <span className="text-muted-foreground">Atual: </span>
            <span className="num">{currentName}</span>
          </p>
        )}
        {remoteChange && (
          <p role="status" className="mt-2 rounded-lg border border-warning/35 bg-warning/10 p-2 text-sm text-warning">
            Este valor mudou em outra tela e agora é {remoteName}. Seu rascunho continua aqui: salve para usar o seu.
          </p>
        )}
        {warnings.length > 0 && (
          <ul role="status" className="mt-2 space-y-1 rounded-lg border border-warning/35 bg-warning/10 p-2 text-sm text-warning">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {row.key === "DISCORD_BLACKLIST_CHANNEL_ID" && <p className="mt-2 text-xs text-muted-foreground">{SAVED_LOCATION_NOTE}</p>}
        {error && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 md:justify-end" aria-busy={busy !== null}>
        {isRegion ? (
          <select
            id={fieldId}
            aria-labelledby={`${fieldId}-label`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="h-9 w-72 rounded-md border bg-background px-3 text-sm"
          >
            <option value="">Desligada</option>
            {ALBION_REGIONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        ) : (
          <ItemPicker label={row.label} fieldId={fieldId} items={items} value={draft} onChange={setDraft} noun={TYPE_NOUN[row.type]} />
        )}
        <Button size="sm" variant={dirty ? "default" : "outline"} onClick={onSave} disabled={!dirty}>
          {busy === "save" ? "Salvando…" : "Salvar"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setConfirmClear(true)} disabled={row.value === null}>
          {busy === "clear" ? "Limpando…" : "Limpar"}
        </Button>
      </div>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Limpar {row.label}?</DialogTitle>
            <DialogDescription>{CLEAR_IMPACT[row.key] ?? "Esta função para de funcionar até alguém escolher de novo."}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmClear(false)}>
              Manter
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClear(false);
                setDraft("");
                void save(null);
              }}
            >
              Limpar mesmo assim
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** Configurações de funcionamento (TASK-122). Só admin, só computador: a API já recusa quem não é admin. */
export function AdminSettings() {
  const [rows, setRows] = useState<SettingRow[] | null>(null);
  const [options, setOptions] = useState<SettingsOptions | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([listSettings(), listSettingsOptions()])
      .then(([list, opts]) => {
        setRows(list.settings);
        setOptions(opts);
      })
      .catch((e: unknown) => setError(errorText(e, "Não consegui carregar as configurações.")));
  }, []);

  useEffect(load, [load]);

  const itemsFor = (type: SettingRow["type"]): SettingItem[] | null => {
    if (!options?.available) return null;
    const sorted = (list: SettingItem[] | undefined) => [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    switch (type) {
      case "text_channel":
        return sorted(options.textChannels);
      case "voice_channel":
        return sorted(options.voiceChannels);
      case "category":
        return sorted(options.categories);
      case "role":
        return sorted(options.roles);
      case "emoji":
        return sorted(options.emojis);
      default:
        return null;
    }
  };

  return (
    <>
      <PageHeader title="Configurações" description="Canais, cargos e região usados pelo bot. Só admin muda; a mudança vale na hora, sem reiniciar." />
      <p className="mb-6 text-sm text-muted-foreground md:hidden">Configurações são feitas no computador.</p>
      <div className="hidden md:block">
        {error && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={load}>
              Tentar de novo
            </Button>
          </div>
        )}
        {!rows && !error && <p className="text-muted-foreground">Carregando configurações…</p>}
        {rows && !options?.available && <p className="mb-4 rounded-xl border bg-card p-3 text-sm text-muted-foreground">{MANUAL_HELP}</p>}
        {rows &&
          SECTIONS.map((section) => {
            const sectionRows = rows.filter((r) => r.section === section.id);
            return (
              <section key={section.id} aria-labelledby={`settings-${section.id}`} className="mb-8">
                <h2 id={`settings-${section.id}`} className="mb-2 text-base font-semibold">
                  {section.title}
                </h2>
                <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                  {sectionRows.map((row) => (
                    <SettingLine key={row.key} row={row} items={itemsFor(row.type)} onSaved={load} />
                  ))}
                </ul>
              </section>
            );
          })}
      </div>
    </>
  );
}
