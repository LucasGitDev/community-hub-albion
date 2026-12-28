import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  createManualEntry,
  editEntry,
  getBlacklistEntry,
  listBlacklistEntries,
  listTimelineUsers,
  removeEntry,
  type BanBlacklistOutcome,
  type DbHandle,
  type EditEntryResult,
  type EntryRow,
  type IdentifierKey,
  type IdentifierRow,
  type ListBlacklistQuery,
  type CreateManualEntryResult,
  type RemoveEntryResult,
} from "@albion-hub/db";
import {
  dedupeBlacklistIdentifiers,
  type BlacklistCreateBody,
  type BlacklistEditBody,
  type BlacklistEntryView,
  type BlacklistIdentifierKind,
  type BlacklistIdentifierView,
  type BlacklistPersonRef,
} from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelineEntry, type TimelineDetail, type TimelinePublisher } from "../domain/timeline.js";
import { ListenerSet, type Listener } from "../members/listener-set.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";

/** Rótulos dos identificadores nas linhas da timeline. */
const KIND_LABEL: Record<BlacklistIdentifierKind, string> = {
  game_nick: "nick do jogo",
  common_nick: "apelido",
  discord_id: "id do Discord",
  discord_handle: "@ do Discord",
  player_id: "id no Albion",
};

/** Mudança da blacklist, publicada depois do commit (gancho para o mural, TASK-114.03). */
export type BlacklistChange =
  | { kind: "created"; entryId: string; actorId: string }
  | { kind: "edited"; entryId: string; actorId: string }
  | { kind: "removed"; entryId: string; actorId: string }
  | { kind: "ban_created" | "ban_completed"; entryId: string; actorId: string; userId: string }
  | { kind: "ban_removed"; entryId: string; actorId: string; userId: string | null };

export type ConflictDetail = { kind: BlacklistIdentifierKind; value: string; entry: { id: string; displayName: string } };

export type CreateOutcome = { ok: true; entry: BlacklistEntryView } | { ok: false; reason: "conflict"; conflicts: ConflictDetail[] };
export type EditOutcome =
  | { ok: true; entry: BlacklistEntryView }
  | { ok: false; reason: "not_found" | "removed" | "unknown_identifier" | "same_identifier_in_both_lists" | "last_identifier" }
  | { ok: false; reason: "conflict"; conflicts: ConflictDetail[] };
export type RemoveOutcome = { ok: true; entry: BlacklistEntryView } | Extract<RemoveEntryResult, { ok: false }>;

export interface ListInput {
  q?: string;
  status: "active" | "removed" | "all";
  cursor?: string;
  limit: number;
}

/**
 * Blacklist de pessoas (TASK-114.01, BL8): listar, ver, cadastrar, editar e tirar. Um serviço só: o painel
 * (e, depois, o bot) chama daqui, e as recusas moram nas travas do banco, não num `if` de controller.
 *
 * Timeline (T14): cada operação que muda estado publica depois do commit (T5), com ator e alvo. A nota interna
 * NUNCA entra na timeline: na edição só aparece "nota interna alterada".
 *
 * Gancho (TASK-114.03): `onChange` recebe cada mudança depois do commit, para o mural. Sem ouvinte agora.
 */
@Injectable()
export class BlacklistService {
  private readonly logger = new Logger("Blacklist");
  private readonly changes: ListenerSet<BlacklistChange>;

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {
    this.changes = new ListenerSet<BlacklistChange>(this.logger, "Ouvinte da blacklist");
  }

  /** Registra um ouvinte das mudanças. Retorna a função que o remove. */
  onChange(listener: Listener<BlacklistChange>): () => void {
    return this.changes.add(listener);
  }

  async list(input: ListInput, canReadNotes: boolean): Promise<{ entries: BlacklistEntryView[]; nextCursor: string | null }> {
    const query: ListBlacklistQuery = { q: input.q, status: input.status, limit: input.limit, cursor: input.cursor ? decodeCursor(input.cursor) : undefined };
    const page = await listBlacklistEntries(this.handle.db, query);
    return { entries: await this.views(page.entries, canReadNotes), nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null };
  }

  async get(entryId: string, canReadNotes: boolean): Promise<BlacklistEntryView | null> {
    const entry = await getBlacklistEntry(this.handle.db, entryId);
    return entry ? (await this.views([entry], canReadNotes))[0]! : null;
  }

  async create(actorId: string, body: BlacklistCreateBody): Promise<CreateOutcome> {
    const identifiers = identifierKeys(body.identifiers);
    const result: CreateManualEntryResult = await createManualEntry(this.handle.db, {
      actorId,
      displayName: body.displayName,
      publicText: body.publicText,
      internalNote: body.internalNote,
      identifiers,
    });
    if (!result.ok) return { ok: false, reason: "conflict", conflicts: this.conflictDetails(result.conflicts) };
    const view = (await this.views([result.entry], true))[0]!;
    await this.publish("blacklist.added", "Adicionada à blacklist", actorId, result.entry, [
      { name: "Mural", value: result.entry.publicText ?? "nenhum" },
      { name: "Identificadores", value: identifierList(result.entry.identifiers) },
    ]);
    await this.emit({ kind: "created", entryId: result.entry.id, actorId });
    return { ok: true, entry: view };
  }

  async edit(actorId: string, entryId: string, body: BlacklistEditBody, canReadNotes: boolean): Promise<EditOutcome> {
    const result: EditEntryResult = await editEntry(this.handle.db, {
      entryId,
      actorId,
      displayName: body.displayName,
      publicText: body.publicText,
      internalNote: body.internalNote,
      addIdentifiers: body.addIdentifiers ? identifierKeys(body.addIdentifiers) : undefined,
      removeIdentifierIds: body.removeIdentifierIds,
    });
    if (!result.ok) {
      if (result.reason === "conflict") return { ok: false, reason: "conflict", conflicts: this.conflictDetails(result.conflicts) };
      return { ok: false, reason: result.reason };
    }
    const view = (await this.views([result.after], canReadNotes))[0]!;
    const details = editDetails(result);
    if (details.length > 0) {
      await this.publish("blacklist.edited", "Blacklist editada", actorId, result.after, details);
      await this.emit({ kind: "edited", entryId, actorId });
    }
    return { ok: true, entry: view };
  }

  async remove(actorId: string, entryId: string, canReadNotes: boolean): Promise<RemoveOutcome> {
    const result = await removeEntry(this.handle.db, { entryId, actorId });
    if (!result.ok) return result;
    const view = (await this.views([result.entry], canReadNotes))[0]!;
    await this.publish("blacklist.removed", "Tirada da blacklist", actorId, result.entry, [{ name: "Motivo", value: "tirada pelo painel" }]);
    await this.emit({ kind: "removed", entryId, actorId });
    return { ok: true, entry: view };
  }

  /**
   * Chamado pelo banimento depois do commit. Uma linha na timeline dizendo se criou ou completou (BL2),
   * e o evento para o mural. Sem entrada (nenhum identificador livre), não publica nada.
   */
  async announceBan(actorId: string, userId: string, outcome: BanBlacklistOutcome): Promise<void> {
    if (outcome.action === "none" || !outcome.entryId || !outcome.displayName) return;
    const action: TimelineEntry["action"] = outcome.action === "created" ? "blacklist.ban_created" : "blacklist.ban_completed";
    const summary = outcome.action === "created" ? "Entrada criada pelo banimento" : "Entrada completada pelo banimento";
    const entryId = outcome.entryId;
    const displayName = outcome.displayName;
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId]);
      const details: TimelineDetail[] = outcome.leftOut.length > 0 ? [{ name: "Ficou de fora", value: outcome.leftOut.join("; ") }] : [];
      return { action, summary: `${summary}: ${displayName}`, actor: people.actor(actorId), target: { name: displayName, id: entryId }, recordId: entryId, details };
    });
    await this.emit({ kind: outcome.action === "created" ? "ban_created" : "ban_completed", entryId, actorId, userId });
  }

  /** Chamado pelo desbanimento depois do commit: cada entrada de banimento tirada vira uma linha. */
  async announceUnban(actorId: string, userId: string, removed: EntryRow[]): Promise<void> {
    for (const entry of removed) {
      await this.publish("blacklist.removed", "Tirada da blacklist pelo desbanimento", actorId, entry, [{ name: "Motivo", value: "desbanimento" }]);
      await this.emit({ kind: "ban_removed", entryId: entry.id, actorId, userId });
    }
  }

  private async emit(change: BlacklistChange): Promise<void> {
    await this.changes.emit(change, change.kind);
  }

  private publish(action: TimelineEntry["action"], verb: string, actorId: string, entry: EntryRow, details: TimelineDetail[]): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId]);
      return { action, summary: `${verb}: ${entry.displayName}`, actor: people.actor(actorId), target: { name: entry.displayName, id: entry.id }, recordId: entry.id, details };
    });
  }

  /** Nomes de quem aparece na entrada (pessoa vinculada, quem criou, quem tirou). Sem nome, o id curto. */
  private async views(entries: EntryRow[], canReadNotes: boolean): Promise<BlacklistEntryView[]> {
    const ids = entries.flatMap((e) => [e.linkedUserId, e.createdByUserId, e.removedByUserId]).filter((id): id is string => typeof id === "string");
    const people = await listTimelineUsers(this.handle.db, ids);
    const ref = (id: string | null): BlacklistPersonRef | null => (id ? { id, name: people.get(id)?.name ?? `Usuário ${id.slice(0, 8)}` } : null);
    return entries.map((e) => ({
      id: e.id,
      displayName: e.displayName,
      publicText: e.publicText,
      internalNote: canReadNotes ? e.internalNote : null,
      origin: e.origin,
      active: e.active,
      linkedUser: ref(e.linkedUserId),
      identifiers: e.identifiers.map(toIdentifierView),
      createdAt: e.createdAt.toISOString(),
      createdBy: ref(e.createdByUserId),
      updatedAt: e.updatedAt.toISOString(),
      removedAt: e.removedAt ? e.removedAt.toISOString() : null,
      removedBy: ref(e.removedByUserId),
    }));
  }

  /** Quem já tem o identificador, com o nome da entrada, para a recusa dizer em qual está. */
  private conflictDetails(conflicts: { kind: BlacklistIdentifierKind; value: string; entryId: string; entryName: string }[]): ConflictDetail[] {
    return conflicts.map((c) => ({ kind: c.kind, value: c.value, entry: { id: c.entryId, displayName: c.entryName } }));
  }
}

function identifierKeys(identifiers: readonly { kind: BlacklistIdentifierKind; value: string }[]): IdentifierKey[] {
  return dedupeBlacklistIdentifiers(identifiers).map((i) => ({ kind: i.kind, value: i.value, normalizedValue: i.normalizedValue }));
}

function toIdentifierView(row: IdentifierRow): BlacklistIdentifierView {
  return { id: row.id, kind: row.kind, value: row.value, active: row.active };
}

function identifierList(identifiers: readonly IdentifierRow[]): string {
  return identifiers.length === 0 ? "nenhum" : identifiers.map((i) => `${KIND_LABEL[i.kind]}: ${i.value}`).join("; ");
}

/**
 * Campos que a edição mudou, com antes e depois. A nota interna NUNCA aparece: só "nota interna alterada".
 * Um campo igual não entra, então uma edição sem mudança real não polui a timeline.
 */
function editDetails(result: Extract<EditEntryResult, { ok: true }>): TimelineDetail[] {
  const { before, after, added, removed } = result;
  const details: TimelineDetail[] = [];
  if (before.displayName !== after.displayName) details.push({ name: "Nome", value: `de "${before.displayName}" para "${after.displayName}"` });
  if (before.publicText !== after.publicText) details.push({ name: "Mural", value: `de "${before.publicText ?? "nenhum"}" para "${after.publicText ?? "nenhum"}"` });
  if (before.internalNote !== after.internalNote) details.push({ name: "Nota interna", value: "nota interna alterada" });
  if (added.length > 0) details.push({ name: "Identificadores incluídos", value: identifierList(added) });
  if (removed.length > 0) details.push({ name: "Identificadores tirados", value: identifierList(removed) });
  return details;
}

/** Cursor opaco: data de criação e id da última linha da página. */
export function encodeCursor(cursor: { createdAt: Date; id: string }): string {
  return Buffer.from(`${cursor.createdAt.toISOString()}|${cursor.id}`, "utf8").toString("base64url");
}

export function decodeCursor(raw: string): { createdAt: Date; id: string } {
  const [iso, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  const createdAt = new Date(iso ?? "");
  if (!id || Number.isNaN(createdAt.getTime())) throw new Error("cursor inválido");
  return { createdAt, id };
}
