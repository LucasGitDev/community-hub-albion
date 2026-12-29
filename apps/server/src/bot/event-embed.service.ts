import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
  deleteEventPublication,
  findEventPublication,
  insertEventPublication,
  listEventPublications,
  listEventSignupMembers,
  listEvents,
  replaceEventPublicationMessage,
  setEventDiscordMessageId,
  type DbHandle,
  type EventPublication,
  type EventSignupMember,
} from "@albion-hub/db";
import { formatEventCode, type EventDto, type EventStatus } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError, describeEventCopyError } from "../domain/discord-errors.js";
import type { EmbedView } from "../domain/embed-view.js";
import { buildEventEmbed, eventPageUrl, type EventEmbedMember, type EventEmbedRole } from "../domain/event-embed.js";
import { isRepublishable } from "../domain/event-voice.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { EVENTS_CHANNEL_GATEWAY, type EventsChannelGateway } from "./events-channel.gateway.js";

/** `PUBLIC_URL` do painel: a página do evento sai da mensagem só com ela em https (TASK-110). */
export const EVENT_PAGE_PUBLIC_URL = Symbol("EVENT_PAGE_PUBLIC_URL");

const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_MESSAGE = 10008;

export interface PublicationChannel {
  id: string;
  name?: string | null;
}

export type RepublishResult =
  /** `main`: o destino é o canal de eventos, onde só existe a original. */
  | { ok: true; outcome: "posted" | "updated" | "main" }
  | { ok: false; reason: "not_found" | "main_unpublished" }
  | { ok: false; reason: "ineligible"; status: EventStatus }
  | { ok: false; reason: "discord"; error: unknown };

/** `error` ausente = não há mensagem original e o evento não está em estado de ganhar uma. */
type OriginalSync = { ok: true; posted: boolean } | { ok: false; error?: unknown };

interface EventView {
  event: EventDto;
  view: EmbedView;
}

/**
 * Mensagens de inscrição do evento: a original no canal de eventos (TASK-022, AC#1) e as cópias em
 * outros canais (TASK-062). Assina os hooks pós-commit: transição de estado (abriu, fechou, começou,
 * cancelou), correção de nome, descrição ou taxa (ME8) e mudança na lista (entrou, saiu, caller moveu). O evento vira mensagem quando abre; depois
 * disso toda mudança edita as mesmas mensagens, então os botões e as vagas nunca ficam mentindo. Falha
 * do Discord é logada e nunca lança: a inscrição já está gravada.
 */
@Injectable()
export class EventEmbedService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("EventEmbed");
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    private readonly events: EventsService,
    private readonly signups: EventSignupsService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(EVENTS_CHANNEL_GATEWAY) private readonly gateway: EventsChannelGateway,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Optional() @Inject(EVENT_PAGE_PUBLIC_URL) private readonly publicUrl: string | null = null,
  ) {}

  onModuleInit(): void {
    this.unsubscribe.push(
      this.events.onEventTransition((e) => this.sync(e.event.id)),
      // Nome, descrição ou taxa mudaram no painel (ME8): a original e as cópias mostram o valor novo.
      this.events.onEventEdited((e) => this.sync(e.event.id)),
      // Vagas de uma role mudaram (TASK-091): uma atualização só, já com as vagas e quem subiu da espera.
      this.events.onRoleSlotsChanged((e) => this.sync(e.event.id)),
      // Roles adicionadas, renomeadas ou tiradas (TASK-092): botões e lista mudam, então o embed inteiro é refeito.
      this.events.onRolesEdited((e) => this.sync(e.event.id)),
      // Prêmio por role mudou (TASK-090): o embed mostra o valor novo junto do nome da role.
      this.events.onRoleBuffunfaChanged((e) => this.sync(e.event.id)),
      this.signups.onSignupChanged((e) => this.sync(e.eventId)),
    );
  }

  onModuleDestroy(): void {
    for (const off of this.unsubscribe.splice(0)) off();
  }

  /**
   * Refaz a mensagem de cada evento aberto. Chamado quando o canal de eventos muda em Configurações (TASK-122, item 4):
   * a mensagem antiga está no canal antigo, então a edição falha com 10008 e a passada publica no canal novo.
   */
  async syncOpenEvents(): Promise<void> {
    const open = await listEvents(this.handle.db, { status: ["open"] });
    for (const event of open) await this.sync(event.id);
  }

  /** Publica ou atualiza todas as mensagens do evento com o estado atual. Rascunho nunca é publicado (AC#1). */
  async sync(eventId: string): Promise<void> {
    let loaded: EventView | null;
    try {
      loaded = await this.load(eventId);
    } catch (error) {
      this.logger.error(`Embed do evento ${eventId}: falha ao ler o banco: ${String(error)}`);
      return;
    }
    if (!loaded) {
      this.logger.error(`Embed do evento ${eventId}: evento não encontrado`);
      return;
    }
    // Cada mensagem trata a própria falha, então uma cópia quebrada não segura as outras.
    await Promise.all([this.syncOriginal(loaded), this.syncCopies(loaded)]);
  }

  /**
   * Publica o evento em outro canal (TASK-062). Quem chamou já conferiu a permissão (CASL); aqui fica a
   * regra de estado e a garantia de uma mensagem por canal, sem linha órfã nem mensagem sem linha.
   */
  async republish(eventId: string, channel: PublicationChannel, actorUserId: string): Promise<RepublishResult> {
    const loaded = await this.load(eventId);
    if (!loaded) return { ok: false, reason: "not_found" };
    const { event, view } = loaded;
    if (!isRepublishable(event.status)) return { ok: false, reason: "ineligible", status: event.status };

    if (channel.id === this.gateway.mainChannelId()) {
      const original = await this.syncOriginal(loaded);
      if (!original.ok) return original.error === undefined ? { ok: false, reason: "main_unpublished" } : { ok: false, reason: "discord", error: original.error };
      if (original.posted) await this.publishRepublished(event, channel, actorUserId, event.id);
      return { ok: true, outcome: "main" };
    }

    const existing = await findEventPublication(this.handle.db, eventId, channel.id);
    if (existing) {
      try {
        await this.gateway.editCopy(channel.id, existing.messageId, view);
        await this.sync(eventId);
        return { ok: true, outcome: "updated" };
      } catch (error) {
        // Só mensagem apagada justifica postar de novo; qualquer outra falha duplicaria a que existe.
        if (discordCode(error) !== UNKNOWN_MESSAGE) return this.refused(eventId, channel.id, error);
      }
    }

    let messageId: string;
    try {
      messageId = await this.gateway.postCopy(channel.id, view);
    } catch (error) {
      return this.refused(eventId, channel.id, error);
    }
    let saved: EventPublication | null;
    try {
      saved = existing ? await replaceEventPublicationMessage(this.handle.db, existing.id, existing.messageId, messageId) : null;
      // Sem linha antiga (ou o sync já a removeu por causa da mensagem apagada): grava uma nova.
      saved ??= await insertEventPublication(this.handle.db, { eventId, channelId: channel.id, messageId, publishedBy: actorUserId });
    } catch (error) {
      await this.discard(channel.id, messageId);
      throw error;
    }
    // Outro comando publicou neste canal ao mesmo tempo: fica a mensagem dele.
    if (!saved) await this.discard(channel.id, messageId);
    else await this.publishRepublished(event, channel, actorUserId, saved.id);
    // A lista pode ter mudado entre montar a view e gravar a linha, quando o hook ainda não via a cópia.
    await this.sync(eventId);
    return { ok: true, outcome: saved ? "posted" : "updated" };
  }

  private async load(eventId: string): Promise<EventView | null> {
    const event = await this.events.get(eventId);
    if (!event) return null;
    const members = await listEventSignupMembers(this.handle.db, eventId);
    const view = buildEventEmbed({
      eventId: event.id,
      code: event.code,
      name: event.name,
      description: event.description,
      templateName: event.templateName,
      status: event.status,
      startsAt: event.startsAt ? new Date(event.startsAt) : null,
      roles: rolesWithMembers(event, members),
      cancelReason: event.cancelReason,
      entryFee: BigInt(event.entryFee),
      pageUrl: eventPageUrl(this.publicUrl, event.id),
    });
    return { event, view };
  }

  private async syncOriginal({ event, view }: EventView): Promise<OriginalSync> {
    if (event.discordMessageId) {
      try {
        await this.gateway.editEvent(event.discordMessageId, view);
        return { ok: true, posted: false };
      } catch (error) {
        this.logger.error(`Embed do evento ${event.id}: falha ao editar a mensagem ${event.discordMessageId}. ${describeDiscordError(error)}`);
        // Mensagem apagada no canal: republica enquanto a inscrição ainda está aberta (a galera precisa dos botões).
        if (discordCode(error) !== UNKNOWN_MESSAGE || event.status !== "open") return { ok: false, error };
      }
    } else if (event.status !== "open") {
      return { ok: false }; // rascunho ou evento que nunca foi publicado: não vale publicar agora.
    }

    try {
      await setEventDiscordMessageId(this.handle.db, event.id, await this.gateway.postEvent(view));
      return { ok: true, posted: true };
    } catch (error) {
      this.logger.error(`Embed do evento ${event.id}: falha ao publicar no canal de eventos. ${describeDiscordError(error)}`);
      return { ok: false, error };
    }
  }

  private async syncCopies({ event, view }: EventView): Promise<void> {
    let publications: EventPublication[];
    try {
      publications = await listEventPublications(this.handle.db, event.id);
    } catch (error) {
      this.logger.error(`Embed do evento ${event.id}: falha ao ler as publicações: ${String(error)}`);
      return;
    }
    await Promise.all(publications.map((publication) => this.syncCopy(publication, view)));
  }

  private async syncCopy({ id, eventId, channelId, messageId }: EventPublication, view: EmbedView): Promise<void> {
    try {
      await this.gateway.editCopy(channelId, messageId, view);
    } catch (error) {
      const code = discordCode(error);
      if (code !== UNKNOWN_MESSAGE && code !== UNKNOWN_CHANNEL) {
        this.logger.error(`Embed do evento ${eventId}: falha ao editar a cópia ${messageId}. ${describeEventCopyError(error, channelId)}`);
        return;
      }
      // Alguém apagou a mensagem ou o canal de propósito: a cópia acaba aqui, sem repostar.
      this.logger.warn(`Embed do evento ${eventId}: a cópia ${messageId} do canal ${channelId} foi apagada no Discord; removendo a publicação.`);
      try {
        await deleteEventPublication(this.handle.db, id, messageId);
      } catch (dbError) {
        this.logger.error(`Embed do evento ${eventId}: falha ao remover a publicação ${id}: ${String(dbError)}`);
      }
    }
  }

  private refused(eventId: string, channelId: string, error: unknown): RepublishResult {
    this.logger.error(`Embed do evento ${eventId}: falha ao republicar. ${describeEventCopyError(error, channelId)}`);
    return { ok: false, reason: "discord", error };
  }

  private async discard(channelId: string, messageId: string): Promise<void> {
    try {
      await this.gateway.deleteCopy(channelId, messageId);
    } catch (error) {
      this.logger.error(`Não consegui apagar a mensagem ${messageId}, que ficou sem registro. ${describeEventCopyError(error, channelId)}`);
    }
  }

  private publishRepublished(event: EventDto, channel: PublicationChannel, actorUserId: string, recordId: string): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorUserId]);
      return {
        action: "event.republished" as const,
        summary: `Evento republicado: ${event.name} (${formatEventCode(event.code)})`,
        actor: people.actor(actorUserId),
        target: { name: `${event.name} (${formatEventCode(event.code)})`, id: event.id },
        recordId,
        details: [{ name: "Canal", value: channel.name ? `${channel.name} (${channel.id})` : channel.id }],
      };
    });
  }
}

/** Cruza as vagas do evento com os inscritos ativos, mantendo a ordem das roles e da espera. */
function rolesWithMembers(event: EventDto, members: readonly EventSignupMember[]): EventEmbedRole[] {
  const person = (m: EventSignupMember): EventEmbedMember => ({ discordId: m.discordId, gameNick: m.gameNick });
  return event.roles.map((role) => ({
    slotId: role.id,
    name: role.name,
    description: role.description,
    slots: role.slots,
    buffunfaValue: BigInt(role.buffunfaValue),
    confirmed: members.filter((m) => m.slotId === role.id && m.status === "confirmed").map(person),
    waitlist: members.filter((m) => m.slotId === role.id && m.status === "waitlist").sort((a, b) => a.position - b.position).map(person),
  }));
}

const discordCode = (error: unknown) => (typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined);
