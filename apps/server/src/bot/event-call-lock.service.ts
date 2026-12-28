import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { getEvent, listEventSignupMembers, listTimelineUsers, listUserEventSignups, type DbHandle, type TimelineUser } from "@albion-hub/db";
import type { EventDto } from "@albion-hub/shared";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import { DEFAULT_DISCORD_CALL_TIMEOUT_MS, withDeadline } from "../members/ban-role-removal.service.js";
import type { MemberAccessHook } from "../members/member-access.hook.js";
import { callAllowedDiscordIds, callLockTargets } from "../domain/event-call-menu.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { EventSignupsService } from "../events/event-signups.service.js";
import { EventsService } from "../events/events.service.js";
import { publishAfterCommit } from "../timeline/timeline-people.js";
import { KeyedSerialQueue } from "./keyed-serial-queue.js";
import { EVENT_VOICE_GATEWAY, type CallConnectSnapshot, type EventVoiceGateway, type MemberConnectOverwrite } from "./event-voice.gateway.js";

/** Prazos do Discord: cada chamada de leitura ou de uma pessoa, e a operação de fechar ou abrir inteira. */
export interface EventCallTiming {
  callTimeoutMs: number;
  lockTimeoutMs: number;
}
export const EVENT_CALL_TIMING = Symbol("EVENT_CALL_TIMING");
/** 20 s por chamada (o discord.js já corta em 15 s). Fechar ou abrir manda uma escrita por inscrito: 120 s. */
export const DEFAULT_EVENT_CALL_TIMING: EventCallTiming = { callTimeoutMs: DEFAULT_DISCORD_CALL_TIMEOUT_MS, lockTimeoutMs: 120_000 };

/**
 * Permissão de entrada da call que acompanha a lista de inscritos (TASK-111, PE10 e ME1).
 *
 * - **Call aberta: nada é escrito** (item 3). Só a leitura do `@everyone` decide isso.
 * - **Call fechada:** quem mudou a lista (inscrição, desistência, mover, tirar, adicionar no meio, vagas) tem a
 *   permissão reaplicada pela regra única `callAllowedDiscordIds`, lida do banco **na hora de executar**.
 * - Os ganchos são os mesmos que o embed já escuta (`EventSignupsService.onSignupChanged` e
 *   `EventsService.onRoleSlotsChanged`): nenhuma rota chama este serviço diretamente.
 * - Toda mudança de canal passa pela fila por canal (`KeyedSerialQueue`), junto com fechar e abrir do menu.
 * - O listener só enfileira: a resposta de quem mudou a lista não espera o Discord (item 6). Falha vira uma
 *   linha na timeline, sem repetição (item 6).
 */
@Injectable()
export class EventCallLockService implements OnModuleInit, OnModuleDestroy, MemberAccessHook {
  private readonly logger = new Logger("EventCallLock");
  private readonly queue = new KeyedSerialQueue();
  private readonly unsubscribe: (() => void)[] = [];
  /** Gancho do banimento ainda rodando (é disparado sem `await`, então a fila sozinha não o enxerga). */
  private accessInFlight = 0;

  constructor(
    private readonly events: EventsService,
    private readonly signups: EventSignupsService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(EVENT_VOICE_GATEWAY) private readonly gateway: EventVoiceGateway,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Inject(EVENT_CALL_TIMING) private readonly timing: EventCallTiming,
  ) {}

  onModuleInit(): void {
    this.unsubscribe.push(
      this.signups.onSignupChanged((e) => this.afterListChange(e.eventId, [e.signup.userId, e.promoted?.userId])),
      // Vagas mudam quem é confirmado, não quem está na lista: a espera também pode entrar. Reaplicar é inofensivo.
      this.events.onRoleSlotsChanged((e) => this.afterListChange(e.event.id, e.promoted.map((p) => p.userId))),
    );
  }

  onModuleDestroy(): void {
    for (const off of this.unsubscribe.splice(0)) off();
  }

  /**
   * Fechar ou abrir a call pelo menu (TASK-085). Entra na mesma fila das mudanças da lista, e a lista é lida
   * do banco quando o job roda. Erro sobe para quem clicou (o menu responde). `allowed` é o tamanho da lista
   * de quem pode entrar, como antes; os alvos de escrita vêm de `callLockTargets`.
   */
  lockCall(eventId: string, channelId: string, locked: boolean, reason: string): Promise<{ allowed: number; failed: number }> {
    return this.queue.run(channelId, async () => {
      const signups = await listEventSignupMembers(this.handle.db, eventId);
      const { allow, clear } = callLockTargets(signups, locked);
      const { failed } = await withDeadline(this.gateway.setChannelConnectLock(channelId, locked, allow, clear, reason), this.timing.lockTimeoutMs);
      return { allowed: callAllowedDiscordIds(signups).length, failed };
    });
  }

  /**
   * Banir ou desbanir (TASK-111, gancho do MemberBanService). Em cada evento em andamento com canal em que a pessoa
   * tem inscrição ativa, reaplica a regra só para ela: banido perde a liberação, desbanido com inscrição volta.
   * Só lê o banco antes de enfileirar; quem chama não espera o Discord.
   */
  async accessChanged(userId: string): Promise<void> {
    this.accessInFlight++;
    try {
      const withChannel = (await this.events.list({ status: ["running"] })).filter((e) => e.voiceChannelId);
      if (withChannel.length === 0) return;
      const active = await listUserEventSignups(this.handle.db, userId, withChannel.map((e) => e.id));
      const involved = new Set(active.map((s) => s.eventId));
      for (const event of withChannel) if (involved.has(event.id)) await this.afterListChange(event.id, [userId]);
    } finally {
      this.accessInFlight--;
    }
  }

  /** Quantas chaves (canais) têm trabalho pendente. Para teste. */
  get pendingChannels(): number {
    return this.queue.pendingKeys;
  }

  /** Trabalho ainda não terminado: canais na fila e gancho de banimento que ainda lê o banco. Para teste. */
  get pendingWork(): number {
    return this.queue.pendingKeys + this.accessInFlight;
  }

  /** Listener: decide se há o que reaplicar, enfileira e volta. Nunca espera o Discord. */
  private async afterListChange(eventId: string, userIds: readonly (string | null | undefined)[]): Promise<void> {
    const ids = [...new Set(userIds.filter((id): id is string => typeof id === "string"))];
    let event: EventDto | null;
    try {
      event = await getEvent(this.handle.db, eventId);
    } catch (error) {
      this.logger.error(`Evento ${eventId}: não consegui ler o evento para reaplicar a call. ${String(error)}`);
      return;
    }
    // Sem canal, evento fora de andamento: silêncio. O finish e o cancelamento cuidam do canal (item 7).
    if (!event || event.status !== "running" || !event.voiceChannelId) return;
    const channelId = event.voiceChannelId;
    void this.queue.run(channelId, () => this.reconcile(eventId, channelId, ids)).catch((error: unknown) => {
      this.logger.error(`Evento ${eventId}: reaplicar a call falhou. ${String(error)}`);
    });
  }

  /** Reaplica a regra a quem mudou, lendo o estado atual do banco e do Discord. Só escreve com a call fechada. */
  private async reconcile(eventId: string, channelId: string, userIds: readonly string[]): Promise<void> {
    const event = await getEvent(this.handle.db, eventId);
    // Evento acabou ou o canal já não é este: nada a reaplicar (item 7).
    if (!event || event.status !== "running" || event.voiceChannelId !== channelId) return;

    let state: CallConnectSnapshot | null;
    try {
      state = await withDeadline(this.gateway.readCallConnect(channelId), this.timing.callTimeoutMs);
    } catch (error) {
      await this.failed(event, null, "ler a permissão da call", error);
      return;
    }
    // Canal apagado na mão: silêncio. Call aberta: nenhuma escrita (item 3).
    if (!state?.everyoneLocked) return;

    const allowed = new Set(callAllowedDiscordIds(await listEventSignupMembers(this.handle.db, eventId)));
    const people = await listTimelineUsers(this.handle.db, userIds);
    for (const userId of userIds) {
      const person = people.get(userId);
      // Sem Discord vinculado não há sobrescrita para mexer.
      if (!person?.discordId) continue;
      await this.applyAccess(event, channelId, person, allowed.has(person.discordId), state.members.get(person.discordId));
    }
  }

  /**
   * Uma pessoa. Só escreve quando o estado difere do alvo, e só mexe na liberação que o bot põe: uma sobrescrita
   * negando `Connect` à mão ou com `Connect` vindo de outro lugar não é tocada para tirar.
   */
  private async applyAccess(event: EventDto, channelId: string, person: TimelineUser, shouldConnect: boolean, overwrite: MemberConnectOverwrite | undefined): Promise<void> {
    const botGrant = overwrite?.connectAllowed === true && overwrite.connectDenied === false;
    const reason = `Lista de inscritos do evento ${event.name}`;
    try {
      if (shouldConnect) {
        if (botGrant) return;
        await withDeadline(this.gateway.grantConnect(channelId, person.discordId, reason), this.timing.callTimeoutMs);
      } else {
        if (!botGrant) return;
        await withDeadline(this.gateway.revokeConnect(channelId, person.discordId, reason, overwrite.hasOtherBits), this.timing.callTimeoutMs);
      }
    } catch (error) {
      await this.failed(event, person, shouldConnect ? "liberar a entrada" : "tirar a liberação de entrada", error);
    }
  }

  /** Uma linha por ocorrência na timeline, com o que não deu certo e a frase do erro. Nunca repete nem tenta de novo. */
  private async failed(event: EventDto, person: TimelineUser | null, what: string, error: unknown): Promise<void> {
    const reason = describeDiscordError(error);
    this.logger.error(`Evento ${event.id}: não consegui ${what}${person ? ` de ${person.discordId}` : ""}. ${reason}`);
    await publishAfterCommit(this.timeline, this.logger, async () => ({
      action: "event.call_access_failed",
      summary: `Call sem a permissão da lista: ${event.name}`,
      actor: { kind: "system", name: "Lista de inscritos" },
      target: person ? { name: person.name, id: person.id, discordId: person.discordId } : { name: event.name, id: event.id },
      recordId: event.id,
      details: [
        { name: "Evento", value: event.name },
        { name: "Não deu certo", value: `Não consegui ${what}` },
        { name: "Motivo", value: reason },
      ],
    }));
  }
}
