import { Inject, Injectable, Logger, UseInterceptors } from "@nestjs/common";
import { blacklistCreateBodySchema, UUID_PATTERN, type BlacklistIdentifierInput } from "@albion-hub/shared";
import type { DbHandle } from "@albion-hub/db";
import { AutocompleteInteraction, MessageFlags, type User } from "discord.js";
import { AutocompleteInterceptor, Context, createCommandGroupDecorator, Options, StringOption, Subcommand, UserOption } from "necord";
import { BOT_BANNED_REPLY, loadBotActor } from "../auth/bot-actor.js";
import { BlacklistService, type ConflictDetail } from "../blacklist/blacklist.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { describeDiscordError } from "../domain/discord-errors.js";
import { autocompleteName, BLACKLIST_COMMAND, BLACKLIST_REPLIES, formatConsultaReply } from "../domain/blacklist-command.js";
import { isConfiguredGuild } from "../domain/register-nick.js";
import { DISCORD_GUILD_ID } from "./discord-guild.gateway.js";

const BlacklistCommandGroup = createCommandGroupDecorator({ name: BLACKLIST_COMMAND.name, description: BLACKLIST_COMMAND.description });

/** Subconjunto de ChatInputCommandInteraction usado aqui (os testes simulam). */
export interface BlacklistCommandInteraction {
  guildId: string | null;
  user: { id: string };
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
}

/** Subconjunto de AutocompleteInteraction usado aqui. */
export interface BlacklistAutocompleteInteraction {
  guildId: string | null;
  user: { id: string };
  options: { getFocused(): string };
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}

const { nick, member, publicText, internalNote, entry } = BLACKLIST_COMMAND.options;

export class BlacklistAddOptions {
  @StringOption({ name: nick.name, description: nick.description, required: true, max_length: 100 })
  nick!: string;

  @UserOption({ name: member.name, description: member.description, required: false })
  membro?: User;

  @StringOption({ name: publicText.name, description: publicText.description, required: false, max_length: 500 })
  mural?: string;

  @StringOption({ name: internalNote.name, description: internalNote.description, required: false, max_length: 2000 })
  nota?: string;
}

export class BlacklistCheckOptions {
  @StringOption({ name: nick.name, description: nick.description, required: false, max_length: 100 })
  nick?: string;

  @UserOption({ name: member.name, description: member.description, required: false })
  membro?: User;
}

export class BlacklistRemoveOptions {
  @StringOption({ name: entry.name, description: entry.description, required: true, autocomplete: true })
  entrada!: string;
}

/** Sugestões de `tirar`: só para quem gerencia. Quem não pode ver a lista recebe vazio, sem nome nenhum. */
@Injectable()
export class BlacklistEntryAutocomplete extends AutocompleteInterceptor {
  private readonly logger = new Logger("BlacklistEntryAutocomplete");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    private readonly blacklist: BlacklistService,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {
    super();
  }

  async transformOptions(interaction: AutocompleteInteraction): Promise<void> {
    const iface = interaction as unknown as BlacklistAutocompleteInteraction;
    try {
      const choices = await this.choices(iface);
      await iface.respond(choices);
    } catch (error) {
      this.logger.error(`Sugestões do /${BLACKLIST_COMMAND.name} falharam: ${describeDiscordError(error)}`);
      await iface.respond([]).catch(() => undefined);
    }
  }

  private async choices(interaction: BlacklistAutocompleteInteraction): Promise<{ name: string; value: string }[]> {
    if (!isConfiguredGuild(interaction.guildId, this.guildId)) return [];
    const actor = await loadBotActor(this.handle.db, { discordId: interaction.user.id });
    if (actor.status !== "ok" || !actor.ability.can("manage", "Blacklist")) return [];
    const typed = interaction.options.getFocused().trim();
    const page = await this.blacklist.list({ q: typed || undefined, status: "active", limit: 25 }, false);
    return page.entries.map((e) => ({ name: autocompleteName(e), value: e.id }));
  }
}

/**
 * `/blacklist adicionar | consultar | tirar` (TASK-114.04, BL8). Só staff e admin, conferidos no servidor a cada uso
 * (inclusive no autocomplete): banido, membro e caller recebem recusa. Todo caminho chama o `BlacklistService` do painel,
 * com a mesma validação (`blacklistCreateBodySchema`), a mesma timeline e o mesmo mural. Resposta sempre efêmera e com
 * defer antes do trabalho.
 */
@BlacklistCommandGroup()
@Injectable()
export class BlacklistCommand {
  private readonly logger = new Logger("BlacklistCommand");

  constructor(
    private readonly blacklist: BlacklistService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(DISCORD_GUILD_ID) private readonly guildId: string,
  ) {}

  @Subcommand({ name: BLACKLIST_COMMAND.add.name, description: BLACKLIST_COMMAND.add.description })
  async onAdd(@Context() [interaction]: [BlacklistCommandInteraction], @Options() opts: BlacklistAddOptions): Promise<void> {
    await this.run(interaction, async (userId) => {
      const identifiers: BlacklistIdentifierInput[] = [{ kind: "game_nick", value: opts.nick }];
      if (opts.membro) {
        identifiers.push({ kind: "discord_id", value: opts.membro.id }, { kind: "discord_handle", value: opts.membro.username });
      }
      const parsed = blacklistCreateBodySchema.safeParse({
        displayName: opts.nick,
        publicText: opts.mural ?? null,
        internalNote: opts.nota ?? null,
        identifiers,
      });
      if (!parsed.success) return parsed.error.issues[0]?.message ?? BLACKLIST_REPLIES.failed;
      const result = await this.blacklist.create(userId, parsed.data);
      if (!result.ok) return conflictMessage(result.conflicts);
      return BLACKLIST_REPLIES.added(result.entry.displayName);
    });
  }

  @Subcommand({ name: BLACKLIST_COMMAND.check.name, description: BLACKLIST_COMMAND.check.description })
  async onCheck(@Context() [interaction]: [BlacklistCommandInteraction], @Options() opts: BlacklistCheckOptions): Promise<void> {
    await this.run(interaction, async () => {
      const query = opts.membro?.id ?? opts.nick?.trim();
      if (!query) return BLACKLIST_REPLIES.needTarget;
      const page = await this.blacklist.list({ q: query, status: "active", limit: 10 }, true);
      if (page.entries.length === 0) return BLACKLIST_REPLIES.noActiveEntries(opts.membro ? `@${opts.membro.username}` : query);
      return formatConsultaReply(page.entries);
    });
  }

  @Subcommand({ name: BLACKLIST_COMMAND.remove.name, description: BLACKLIST_COMMAND.remove.description })
  @UseInterceptors(BlacklistEntryAutocomplete)
  async onRemove(@Context() [interaction]: [BlacklistCommandInteraction], @Options() opts: BlacklistRemoveOptions): Promise<void> {
    await this.run(interaction, async (userId) => {
      // Só id de entrada passa daqui. Texto digitado que não é id vira "não encontrada", sem consultar nada.
      if (!UUID_PATTERN.test(opts.entrada)) return BLACKLIST_REPLIES.notFound;
      const result = await this.blacklist.remove(userId, opts.entrada, true);
      if (result.ok) return BLACKLIST_REPLIES.removed(result.entry.displayName);
      switch (result.reason) {
        case "not_found":
          return BLACKLIST_REPLIES.notFound;
        case "already_removed":
          return BLACKLIST_REPLIES.alreadyRemoved;
        case "protected_target":
          return BLACKLIST_REPLIES.protectedTarget;
        case "still_banned":
          return BLACKLIST_REPLIES.stillBanned;
      }
    });
  }

  /**
   * Caminho comum: defer, depois servidor, banimento, permissão, e só então o trabalho. Falha vira frase efêmera e log.
   */
  private async run(interaction: BlacklistCommandInteraction, work: (userId: string) => Promise<string>): Promise<void> {
    let deferred = false;
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      deferred = true;
      if (!isConfiguredGuild(interaction.guildId, this.guildId)) return await this.respond(interaction, BLACKLIST_REPLIES.wrongGuild, true);
      const actor = await loadBotActor(this.handle.db, { discordId: interaction.user.id });
      if (actor.status === "banned") return await this.respond(interaction, BOT_BANNED_REPLY, true);
      if (actor.status !== "ok" || !actor.ability.can("manage", "Blacklist")) return await this.respond(interaction, BLACKLIST_REPLIES.notStaff, true);
      await this.respond(interaction, await work(actor.userId), true);
    } catch (error) {
      this.logger.error(`/${BLACKLIST_COMMAND.name} de ${interaction.user.id} falhou: ${describeDiscordError(error)}`);
      await this.respond(interaction, BLACKLIST_REPLIES.failed, deferred);
    }
  }

  private async respond(interaction: BlacklistCommandInteraction, content: string, deferred: boolean): Promise<void> {
    try {
      if (deferred) await interaction.editReply({ content });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (error) {
      this.logger.error(`Não consegui responder o /${BLACKLIST_COMMAND.name}: ${describeDiscordError(error)}`);
    }
  }
}

/** Primeiro identificador que já está em outra entrada: a frase diz qual, como no painel. */
function conflictMessage(conflicts: ConflictDetail[]): string {
  const first = conflicts[0];
  return first ? BLACKLIST_REPLIES.conflict(first.kind, first.value, first.entry.displayName) : BLACKLIST_REPLIES.failed;
}
