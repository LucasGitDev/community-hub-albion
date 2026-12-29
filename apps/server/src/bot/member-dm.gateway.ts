import { Inject, Injectable } from "@nestjs/common";
import { Client } from "discord.js";
import type { EmbedView } from "../domain/embed-view.js";
import { toMessagePayload } from "./embed-message.js";
import type { MemberDmGateway } from "../notifications/member-notifier.service.js";

type DmClientLike = {
  users: { fetch(id: string): Promise<{ send(payload: unknown): Promise<unknown> }> };
};

/**
 * Envio dos avisos no privado (TASK-109). Só o envio: a fila, o prazo e a checagem de destinatário ficam no
 * serviço de avisos, fora do bot. Mensagem sem menção (`allowedMentions` vazio, em `toMessagePayload`). Erro
 * do Discord sobe, com o código, para o serviço decidir se tenta de novo.
 */
@Injectable()
export class DiscordJsMemberDmGateway implements MemberDmGateway {
  constructor(@Inject(Client) private readonly client: DmClientLike) {}

  async sendDirect(discordId: string, view: EmbedView): Promise<void> {
    const user = await this.client.users.fetch(discordId);
    await user.send(toMessagePayload(view));
  }
}
