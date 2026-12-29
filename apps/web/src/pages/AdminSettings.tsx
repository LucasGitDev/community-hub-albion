import { ALBION_REGIONS } from "@albion-hub/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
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

/** O que para de funcionar quando a configuração é limpa. Texto da tela, não da API. */
const CLEAR_IMPACT: Record<string, string> = {
  DISCORD_STAFF_CHANNEL_ID: "A fila de nicks, o aviso de saque parado e o aviso da blacklist deixam de aparecer no Discord.",
  DISCORD_EVENTS_CHANNEL_ID: "A mensagem de inscrição dos eventos deixa de ser publicada.",
  DISCORD_WAITING_VOICE_CHANNEL_ID: "O início e o fim de evento deixam de arrastar gente da sala de espera.",
  DISCORD_EVENT_CATEGORY_ID: "Novos eventos deixam de criar canal de voz.",
  DISCORD_MEMBER_ROLE_ID: "A aprovação de nick deixa de dar o cargo Membro.",
  ALBION_REGION: "A conferência de nick na API do Albion fica desligada.",
};

const SAVED_LOCATION_NOTE = "O mural da blacklist, se mudar de canal, reconcilia no canal novo; as mensagens do canal antigo ficam lá.";

/** Pesquisa por nome: texto filtra a lista; escolher grava o id. Sem Discord, aceita o id digitado. */
function ItemPicker({
  label,
  items,
  value,
  onChange,
  disabled,
  manualHint,
}: {
  label: string;
  items: SettingItem[] | null;
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
  manualHint: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const current = items?.find((i) => i.id === value);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => i.name.toLowerCase().includes(q)).slice(0, 8);
  }, [items, query]);

  if (items === null) {
    return (
      <Input
        aria-label={label}
        inputMode="numeric"
        placeholder={manualHint}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.trim())}
        className="h-9 w-72 num"
      />
    );
  }

  return (
    <div className="relative w-72">
      <Input
        aria-label={label}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        placeholder={current ? current.name : "Buscar pelo nome"}
        value={open ? query : current ? current.name : ""}
        disabled={disabled}
        onFocus={() => {
          setQuery("");
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => setQuery(e.target.value)}
        className="h-9"
      />
      {open && (
        <ul role="listbox" aria-label={label} className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
          {matches.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">Nenhum item com esse nome.</li>}
          {matches.map((item) => (
            <li key={item.id} role="option" aria-selected={item.id === value}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(item.id);
                  setOpen(false);
                }}
                className={cn(
                  "press flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                  item.id === value && "font-medium",
                )}
              >
                <span className="truncate">{item.name}</span>
                <span className="num shrink-0 text-xs text-muted-foreground">{item.id}</span>
              </button>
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
  optionsAvailable,
  onSaved,
}: {
  row: SettingRow;
  items: SettingItem[] | null;
  optionsAvailable: boolean;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(row.value ?? "");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const dirty = draft !== (row.value ?? "");
  const pill = STATE_PILL[row.state];
  const isRegion = row.type === "region";
  const itemsForRow = isRegion ? null : items;
  const currentName = row.value ? (items?.find((i) => i.id === row.value)?.name ?? row.value) : null;

  // Valor gravado (ou vindo de outra aba) substitui o rascunho, ajustado durante o render, sem efeito.
  const [seenValue, setSeenValue] = useState(row.value);
  if (seenValue !== row.value) {
    setSeenValue(row.value);
    setDraft(row.value ?? "");
  }

  async function save(value: string | null) {
    setBusy(value === null ? "clear" : "save");
    setError(null);
    try {
      const result = await saveSetting(row.key, value);
      setWarnings(result.warnings);
      toast.success(result.changed ? `${row.label} salvo` : `${row.label} já estava assim`);
      onSaved();
    } catch (e) {
      // Falha mantém o escolhido: o rascunho segue na tela e a linha mostra o motivo.
      setError(errorText(e, "Não foi possível salvar. Tente de novo."));
    } finally {
      setBusy(null);
    }
  }

  function onSave() {
    void save(draft === "" ? null : draft);
  }

  function onClear() {
    if (row.required) {
      setConfirmClear(true);
      return;
    }
    void save(null);
  }

  const inputId = `setting-${row.key}`;

  return (
    <li className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p id={`${inputId}-label`} className="font-medium">
            {row.label}
          </p>
          <Pill tone={pill.tone}>{pill.label}</Pill>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">{row.help}</p>
        <p className="mt-1 text-sm">
          <span className="text-muted-foreground">Atual: </span>
          <span className="num">{currentName ?? "nenhum"}</span>
        </p>
        {warnings.length > 0 && (
          <ul role="status" className="mt-2 space-y-1 rounded-lg border border-warning/35 bg-warning/10 p-2 text-sm text-warning">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {row.key === "DISCORD_BLACKLIST_CHANNEL_ID" && warnings.length === 0 && (
          <p className="mt-2 text-xs text-muted-foreground">{SAVED_LOCATION_NOTE}</p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        {isRegion ? (
          <select
            aria-labelledby={`${inputId}-label`}
            value={draft}
            disabled={busy !== null}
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
          <ItemPicker
            label={row.label}
            items={itemsForRow}
            value={draft}
            onChange={setDraft}
            disabled={busy !== null}
            manualHint={optionsAvailable ? "Id do item" : "Discord indisponível: digite o id"}
          />
        )}
        <Button size="sm" onClick={onSave} disabled={!dirty || busy !== null}>
          {busy === "save" ? "Salvando…" : "Salvar"}
        </Button>
        <Button size="sm" variant="outline" onClick={onClear} disabled={busy !== null || row.value === null}>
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
    switch (type) {
      case "text_channel":
        return options.textChannels ?? [];
      case "voice_channel":
        return options.voiceChannels ?? [];
      case "category":
        return options.categories ?? [];
      case "role":
        return options.roles ?? [];
      case "emoji":
        return options.emojis ?? [];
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
        {rows && !options?.available && (
          <p className="mb-4 rounded-xl border bg-card p-3 text-sm text-muted-foreground">
            O Discord não respondeu agora: a lista de nomes não está disponível. Digite o id do item, ou tente de novo em instantes.
          </p>
        )}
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
                    <SettingLine key={row.key} row={row} items={itemsFor(row.type)} optionsAvailable={!!options?.available} onSaved={load} />
                  ))}
                </ul>
              </section>
            );
          })}
      </div>
    </>
  );
}
