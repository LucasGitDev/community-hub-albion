import { Inject, Injectable, Logger } from "@nestjs/common";
import { listEventSignupMembers, type DbHandle } from "@albion-hub/db";
import { asSubject, isUuid, type Action, type EventDto } from "@albion-hub/shared";
import { MessageFlags } from "discord.js";
import { Button, ComponentParam, Context } from "necord";
import { BOT_BANNED_REPLY, loadBotActor } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import {
  callAllowedDiscordIds,
  EVENT_CALL_FINISH_BUTTON,
  EVENT_CALL_LOCK_BUTTON,
  EVENT_CALL_REPLIES,
  EVENT_CALL_SUMMON_BUTTON,
  EVENT_CALL_UNLOCK_BUTTON,
} from "../domain/event-call-menu.js";
import { EVENT_SUMMON_REPLIES, eventSummonSummary } from "../domain/event-summon.js";
import { EVENT_SUMMONER, type EventSummoner } from "../events/event-summoner.token.js";
import { TIMELINE_PUBLISHER, type TimelineAction, type TimelinePublisher } from "../domain/timeline.js";
import { EventsService } from "../events/events.service.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { EVENT_VOICE_GATEWAY, type EventVoiceGateway } from "./event-voice.gateway.js";

/** Subconjunto de ButtonInteraction usado aqui (os testes simulam). */
export interface CallMenuInteraction {
  user: { id: string };
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
}

type CallAction = "finish" | "lock" | "unlock" | "summon";

/** Ação CASL de cada botão: finalizar é `finish`; mexer na call é `update` do evento. */
const ABILITY: Record<CallAction, Action> = { finish: "finish", lock: "update", unlock: "update", summon: "update" };

/** Ação da timeline de cada botão que não passa pelo serviço de evento (o finish publica sozinho). */
const TIMELINE: Record<"lock" | "unlock", { action: TimelineAction; verb: string }> = {
  lock: { action: "event.call_locked", verb: "Call fechada" },
  unlock: { action: "event.call_unlocked", verb: "Call aberta" },
};

/**
 * Menu de gestão da call (TASK-085, PE9 a PE11; a quarta ação é a TASK-087, PE15/PE16). Botões no chat
 * de texto do canal de voz do evento: chamar quem falta, fechar a call, abrir a call e finalizar o
 * evento. "Chamar quem falta" é **privado**, não menção no chat (PE16): ele delega ao mesmo
 * `EventSummoner` que o painel e o início do evento usam, com intervalo de 5 minutos por pessoa.
 *
 * **Segurança (PE11):** o menu é visível para todo mundo que enxerga a call — o Discord não esconde
 * componente por cargo —, então a checagem é no clique. Quem clicou vem sempre de
 * `interaction.user.id` → usuário do painel → papéis → CASL contra o **evento recarregado agora**,
 * nunca de dado embutido no botão: um custom id forjado não executa nada. Recusa responde efêmero e
 * **não escreve nada** — nem no banco, nem no Discord, nem na timeline.
 *
 * **Finalizar não é uma segunda implementação:** chama `EventsService.transition(..., "finish")`, o
 * mesmo serviço do painel e do `/evento encerrar`, então o canal de voz, o embed e a linha
 * `event.finished` da timeline saem do mesmo hook nos três caminhos (regra do doc-002).
 *
 * **Fechar a call é só permissão (PE10):** nega `Connect` para `@everyone` e libera os inscritos.
 * Não existe campo "call fechada" no evento — o estado é a sobrescrita do canal, e quem já está
 * dentro fica onde está. Falha do Discord (bot sem permissão, canal apagado na mão) vira mensagem
 * clara para quem clicou e não derruba o evento.
 */
@Injectable()
export class EventCallInteractions {
  private readonly logger = new Logger("EventCallMenu");

  constructor(
    private readonly events: EventsService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(EVENT_VOICE_GATEWAY) private readonly gateway: EventVoiceGateway,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Inject(EVENT_SUMMONER) private readonly summons: EventSummoner,
  ) {}

  @Button(EVENT_CALL_FINISH_BUTTON)
  async onFinish(@Context() [interaction]: [CallMenuInteraction], @ComponentParam("eventId") eventId: string): Promise<void> {
    await this.guarded(interaction, eventId, "finish");
  }

  @Button(EVENT_CALL_SUMMON_BUTTON)
  async onSummon(@Context() [interaction]: [CallMenuInteraction], @ComponentParam("eventId") eventId: string): Promise<void> {
    await this.guarded(interaction, eventId, "summon");
  }

  @Button(EVENT_CALL_LOCK_BUTTON)
  async onLock(@Context() [interaction]: [CallMenuInteraction], @ComponentParam("eventId") eventId: string): Promise<void> {
    await this.guarded(interaction, eventId, "lock");
  }

  @Button(EVENT_CALL_UNLOCK_BUTTON)
  async onUnlock(@Context() [interaction]: [CallMenuInteraction], @ComponentParam("eventId") eventId: string): Promise<void> {
    await this.guarded(interaction, eventId, "unlock");
  }

  /** Valida o id, a permissão e o estado antes de qualquer escrita; responde sempre efêmero. */
  private async guarded(interaction: CallMenuInteraction, eventId: string, action: CallAction): Promise<void> {
    let deferred = false;
    try {
      if (!isUuid(eventId)) return void (await interaction.reply(ephemeral(EVENT_CALL_REPLIES.invalid)));
      // Banco + Discord (permissão do canal, mensagem, finalizar) passam fácil dos 3 s da interação.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      await interaction.editReply({ content: await this.act(interaction.user.id, eventId, action) });
    } catch (error) {
      this.logger.error(`Menu da call (${action}) do evento ${eventId} falhou: ${String(error)}`);
      await this.safeRespond(interaction, EVENT_CALL_REPLIES.failed, deferred);
    }
  }

  private async act(discordId: string, eventId: string, action: CallAction): Promise<string> {
    // TASK-112: banido recusa antes de qualquer leitura do evento, e nada é gravado.
    const actor = await loadBotActor(this.handle.db, { discordId });
    if (actor.status === "unregistered") return EVENT_CALL_REPLIES.notRegistered;
    if (actor.status === "banned") return BOT_BANNED_REPLY;
    const { userId, ability } = actor;
    const event = await this.events.get(eventId);
    if (!event) return EVENT_CALL_REPLIES.notFound;

    // PE11: caller do evento (owner) ou staff. As duas condições são a regra do CASL, a mesma da API.
    if (!ability.can(ABILITY[action], asSubject("Event", { ownerId: event.ownerUserId }))) return EVENT_CALL_REPLIES.denied;

    // Evento já finalizado ou cancelado: o menu recusa com o motivo, e nada acontece.
    if (event.status !== "running") return EVENT_CALL_REPLIES.notRunning(event.status);

    if (action === "finish") return this.finish(event, userId);
    if (!event.voiceChannelId) return EVENT_CALL_REPLIES.noChannel;
    // TASK-087 (PE15/PE16): o chamado é o mesmo serviço do painel e do início do evento — o botão não
    // repete regra nenhuma, nem a do intervalo de 5 minutos, nem a da queda para menção.
    if (action === "summon") return this.summon(event.id, userId);
    return this.setLock(event, event.voiceChannelId, userId, action === "lock");
  }

  /** Quarta ação do menu (TASK-087): o serviço já checou tudo; aqui só vira frase para quem clicou. */
  private async summon(eventId: string, userId: string): Promise<string> {
    const result = await this.summons.summon(eventId, userId);
    if (result.ok) return eventSummonSummary(result.outcome);
    if (result.reason === "not_found") return EVENT_CALL_REPLIES.notFound;
    if (result.reason === "denied") return EVENT_SUMMON_REPLIES.denied;
    return result.reason === "no_channel" ? EVENT_SUMMON_REPLIES.noChannel : EVENT_SUMMON_REPLIES.notRunning;
  }

  /** Mesmo serviço do painel (AC#2): o menu não conhece a máquina de estados nem o canal de voz. */
  private async finish(event: EventDto, userId: string): Promise<string> {
    const result = await this.events.transition(event.id, "finish", userId);
    if (result.ok) return EVENT_CALL_REPLIES.finished(result.event.name);
    if (result.reason === "not_found") return EVENT_CALL_REPLIES.notFound;
    if (result.reason === "blocked") return result.message;
    return EVENT_CALL_REPLIES.notRunning(result.from);
  }

  private async setLock(event: EventDto, channelId: string, userId: string, locked: boolean): Promise<string> {
    const signups = await listEventSignupMembers(this.handle.db, event.id);
    const allowed = callAllowedDiscordIds(signups);
    let failed: number;
    try {
      ({ failed } = await this.gateway.setChannelConnectLock(channelId, locked, allowed, `Menu da call do evento ${event.name}`));
    } catch (error) {
      this.logger.error(`Evento ${event.id}: falha ao ${locked ? "fechar" : "abrir"} a call ${channelId}. ${describeDiscordError(error)}`);
      return EVENT_CALL_REPLIES.lockFailed;
    }
    const details = [{ name: "Inscritos liberados", value: String(allowed.length - failed) }];
    if (failed > 0) details.push({ name: "Recusados pelo Discord", value: String(failed) });
    await this.publish(locked ? "lock" : "unlock", event, userId, details);
    const done = locked ? EVENT_CALL_REPLIES.locked : EVENT_CALL_REPLIES.unlocked;
    return failed > 0 ? `${done}\n${EVENT_CALL_REPLIES.someRefused(failed)}` : done;
  }

  /** Linha da timeline com **quem clicou** (AC#7). Falhar aqui nunca desfaz o que já aconteceu (T6). */
  private async publish(action: "lock" | "unlock", event: EventDto, userId: string, details: { name: string; value: string }[]): Promise<void> {
    const meta = TIMELINE[action];
    await publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [userId]);
      return { action: meta.action, summary: `${meta.verb}: ${event.name}`, actor: people.actor(userId), recordId: event.id, details };
    });
  }

  private async safeRespond(interaction: CallMenuInteraction, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content });
      else await interaction.reply(ephemeral(content));
    } catch (error) {
      this.logger.error(`Não consegui responder a interação do menu da call: ${String(error)}`);
    }
  }
}

const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });
