import { Inject, Injectable } from "@nestjs/common";
import { Context, On, type ContextOf } from "necord";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";
import { BlacklistAlertService } from "./blacklist-alert.service.js";

type JoinMemberLike = Pick<ContextOf<"guildMemberAdd">[0], "user" | "guild" | "displayName">;

/**
 * Entrada no servidor para o aviso da blacklist (TASK-114.04, BL5). Irmão do `WelcomeListener`, que cuida das boas-vindas:
 * este ouve a mesma entrada, mas avisa a staff também quando a pessoa não recebe as boas-vindas. Ignora bot e outro servidor.
 */
@Injectable()
export class BlacklistJoinListener {
  constructor(
    private readonly alerts: BlacklistAlertService,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  @On("guildMemberAdd")
  onMemberAdd(@Context() [member]: [JoinMemberLike]): void {
    if (member.guild.id !== this.guildId || member.user.bot) return;
    // Sem await: a entrada não espera a consulta nem o Discord. O serviço nunca rejeita.
    void this.alerts.alertJoin({ discordId: member.user.id, username: member.user.username, displayName: member.displayName });
  }
}
