import { Inject, Injectable, Logger } from "@nestjs/common";
import type { DbHandle } from "@albion-hub/db";
import { ComponentType, MessageFlags, TextInputStyle } from "discord.js";
import { Button, Context, Modal } from "necord";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { DB_HANDLE } from "../db/db.module.js";
import { REGISTER_REPLIES } from "../domain/register-nick.js";
import { WELCOME_NICK_MODAL, WELCOME_REGISTER_BUTTON, WELCOME_REPLIES } from "../domain/welcome-dm.js";
import { NickRegistrationService } from "../members/nick-registration.service.js";
import { registerNickFromDiscord } from "./register-nick.flow.js";
import { WELCOME_GATEWAY, type WelcomeGateway } from "./welcome-dm.gateway.js";

/** Usuário do discord.js usado aqui (testes simulam). */
interface UserLike {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
}
type ReplyOptions = { content: string; flags: MessageFlags.Ephemeral };
/** Subconjunto de ButtonInteraction usado aqui: o botão só abre o modal, sem adiar nem tocar no banco. */
export interface WelcomeButtonLike {
  user: UserLike;
  showModal(modal: ReturnType<typeof toModalPayload>): Promise<unknown>;
  reply(options: ReplyOptions): Promise<unknown>;
}
/** Subconjunto de ModalSubmitInteraction usado aqui. */
export interface WelcomeModalLike {
  user: UserLike;
  fields: { getTextInputValue(customId: string): string };
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
  reply(options: ReplyOptions): Promise<unknown>;
}

/** Payload do modal no formato da API do Discord: um campo de nick com os limites da regra do jogo. */
function toModalPayload() {
  const field = WELCOME_NICK_MODAL.field;
  const referrer = WELCOME_NICK_MODAL.referrerField;
  return {
    custom_id: WELCOME_NICK_MODAL.customId,
    title: WELCOME_NICK_MODAL.title,
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.TextInput,
            custom_id: field.customId,
            label: field.label,
            placeholder: field.placeholder,
            style: TextInputStyle.Short,
            min_length: field.minLength,
            max_length: field.maxLength,
            required: true,
          },
        ],
      },
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.TextInput,
            custom_id: referrer.customId,
            label: referrer.label,
            placeholder: referrer.placeholder,
            style: TextInputStyle.Short,
            min_length: referrer.minLength,
            max_length: referrer.maxLength,
            required: true,
          },
        ],
      },
    ],
  };
}

/**
 * Botão "Registrar meu nick" do privado de boas-vindas (TASK-120, NJ5). O customId é fixo: funciona depois de
 * reiniciar o bot. O botão só abre o modal (a primeira resposta da interação, sem adiar). O envio confere a
 * entrada no servidor, depois o banimento e depois registra pelo mesmo caminho do /registrar.
 */
@Injectable()
export class WelcomeInteractions {
  private readonly logger = new Logger("WelcomeInteractions");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    private readonly registration: NickRegistrationService,
    @Inject(WELCOME_GATEWAY) private readonly gateway: WelcomeGateway,
  ) {}

  @Button(WELCOME_REGISTER_BUTTON)
  async onRegisterButton(@Context() [interaction]: [WelcomeButtonLike]): Promise<void> {
    try {
      await interaction.showModal(toModalPayload());
    } catch (error) {
      this.logger.error(`Não abri o formulário do nick de ${interaction.user.id}: ${String(error)}`);
      await interaction.reply({ content: WELCOME_REPLIES.modalFailed, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }

  @Modal(WELCOME_NICK_MODAL.customId)
  async onNickSubmit(@Context() [interaction]: [WelcomeModalLike]): Promise<void> {
    let deferred = false;
    try {
      // Banco e Discord podem passar dos 3 s: adia antes de qualquer consulta.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      const nick = interaction.fields.getTextInputValue(WELCOME_NICK_MODAL.field.customId);
      // Modal enviado antes de o campo de indicação existir não traz o campo: vira a recusa clara, não erro.
      const referrerNick = readReferrerNick(interaction);
      // Quem não está no servidor não cria conta: a checagem vem antes de qualquer escrita.
      const inGuild = await this.isInGuild(interaction.user.id);
      if (inGuild === null) return void (await interaction.editReply({ content: WELCOME_REPLIES.memberCheckFailed }));
      if (!inGuild) return void (await interaction.editReply({ content: WELCOME_REPLIES.notMember }));
      const outcome = await registerNickFromDiscord(this.handle, this.registration, toProfile(interaction.user), nick, referrerNick ? { nick: referrerNick } : null, "welcome");
      if (outcome.banned) return void (await interaction.editReply({ content: BOT_BANNED_REPLY }));
      // Sem conta é porque o nick era inválido (nada foi gravado): a resposta aponta o botão para tentar de novo.
      const content = outcome.userId === null ? `${outcome.reply}\n\n${WELCOME_REPLIES.retryHint}` : outcome.reply;
      await interaction.editReply({ content });
    } catch (error) {
      this.logger.error(`Formulário do nick de ${interaction.user.id} falhou: ${String(error)}`);
      await this.safeRespond(interaction, REGISTER_REPLIES.failed, deferred);
    }
  }

  /** `null` quando a consulta falhou: quem chama pede nova tentativa em vez de dizer que a pessoa não está no servidor. */
  private async isInGuild(discordId: string): Promise<boolean | null> {
    try {
      return await this.gateway.isGuildMember(discordId);
    } catch (error) {
      this.logger.error(`Não consegui conferir a entrada de ${discordId} no servidor: ${String(error)}`);
      return null;
    }
  }

  private async safeRespond(interaction: WelcomeModalLike, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (error) {
      this.logger.error(`Não consegui responder o formulário do nick: ${String(error)}`);
    }
  }
}

/** Quem te indicou, digitado no modal (TASK-123). Campo ausente ou vazio vira null: a regra recusa quando precisa. */
function readReferrerNick(interaction: WelcomeModalLike): string | null {
  try {
    const value = interaction.fields.getTextInputValue(WELCOME_NICK_MODAL.referrerField.customId).trim();
    return value || null;
  } catch {
    return null;
  }
}

const toProfile = (user: UserLike) => ({ discordId: user.id, discordUsername: user.username, displayName: user.globalName, avatar: user.avatar });
