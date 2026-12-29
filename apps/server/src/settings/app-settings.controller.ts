import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Logger, NotFoundException, Optional, Param, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";
import { Authorize, CurrentAuth } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import type { AuthContext } from "../auth/session.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { checkSettingValue } from "../domain/app-setting-check.js";
import { TIMELINE_PUBLISHER, type TimelinePublisher } from "../domain/timeline.js";
import { type DbHandle } from "@albion-hub/db";
import { APP_SETTINGS, type AppSettingDefinition, appSettingDefinition, isAppSettingKey, isValidAppSettingFormat, type AppSettingType } from "@albion-hub/shared";
import { AppSettingsService } from "./app-settings.service.js";
import { SETTINGS_DISCORD, type SettingsDiscord } from "./settings-discord.js";

/** Estado da linha na tela (TASK-122, item 9): configurado, desligado de propósito, ou falta escolher algo que a função precisa. */
export type SettingState = "configured" | "off" | "attention";

export interface SettingRowView {
  key: string;
  label: string;
  help: string;
  type: AppSettingType;
  section: AppSettingDefinition["section"];
  required: boolean;
  value: string | null;
  state: SettingState;
}

const bodySchema = z.object({ value: z.string().max(64).nullable() });

const FORMAT_HINT: Record<AppSettingType, string> = {
  text_channel: "o id de um canal de texto",
  voice_channel: "o id de um canal de voz",
  category: "o id de uma categoria",
  role: "o id de um cargo",
  emoji: "o id de um emoji",
  region: "americas, europe ou asia",
};

function rowOf(definition: AppSettingDefinition, value: string | null): SettingRowView {
  const state: SettingState = value !== null ? "configured" : definition.required ? "attention" : "off";
  return { key: definition.key, label: definition.label, help: definition.help, type: definition.type, section: definition.section, required: definition.required, value, state };
}

/** Mostra valor de configuração no histórico: vazio fica explícito. */
const shown = (value: string | null): string => value ?? "(vazio)";

/**
 * Configurações de funcionamento (TASK-122). Só admin: o subject `Settings` não é concedido por capacidade.
 * Leitura e gravação passam pelo mesmo serviço; a gravação confere no Discord (quando o bot está ligado),
 * publica na timeline depois do commit e devolve os avisos para a linha da tela.
 */
@Controller("admin/settings")
export class AppSettingsController {
  private readonly logger = new Logger("AppSettings");

  constructor(
    @Inject(AppSettingsService) private readonly settings: AppSettingsService,
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
    @Optional() @Inject(SETTINGS_DISCORD) private readonly discord: SettingsDiscord | null = null,
  ) {}

  @Get()
  @Authorize("read", "Settings")
  list(): { settings: SettingRowView[] } {
    return { settings: APP_SETTINGS.map((definition) => rowOf(definition, this.settings.get(definition.key))) };
  }

  /** Opções para o seletor pelo nome. Bot desligado ou Discord fora: `available: false`, e a tela aceita o id digitado. */
  @Get("options")
  @Authorize("read", "Settings")
  async options(): Promise<{ available: boolean; textChannels?: unknown[]; voiceChannels?: unknown[]; categories?: unknown[]; roles?: unknown[]; emojis?: unknown[] }> {
    const catalog = this.discord ? await this.discord.catalog() : null;
    return catalog ? { available: true, ...catalog } : { available: false };
  }

  @Put(":key")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Settings")
  async update(@Param("key") key: string, @Body() body: unknown, @CurrentAuth() auth: AuthContext): Promise<{ setting: SettingRowView; changed: boolean; warnings: string[] }> {
    if (!isAppSettingKey(key)) throw new NotFoundException("Configuração desconhecida.");
    const definition = appSettingDefinition(key);
    if (!definition) throw new NotFoundException("Configuração desconhecida.");
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Envie { value: string | null }.");
    const value = parsed.data.value === null || parsed.data.value.trim() === "" ? null : parsed.data.value.trim();

    let warnings: string[] = [];
    if (value !== null) {
      if (!isValidAppSettingFormat(definition.type, value)) throw new BadRequestException(`${definition.label}: envie ${FORMAT_HINT[definition.type]}.`);
      const inspection = definition.type === "region" || !this.discord ? undefined : await this.discord.inspect(value);
      const check = checkSettingValue(definition, inspection);
      if (!check.ok) throw new BadRequestException(check.error);
      warnings = check.warnings;
    }

    const result = await this.settings.update(key, value, auth.user.id);
    // Depois do commit: a timeline publica quem, o quê, de que valor para qual. Gravar o mesmo valor não publica.
    if (result.changed) {
      await publishAfterCommit(this.timeline, this.logger, async () => {
        const people = await loadTimelinePeople(this.handle.db, [auth.user.id]);
        return {
          action: "settings.changed",
          summary: `Configuração alterada: ${definition.label}`,
          actor: people.actor(auth.user.id),
          details: [
            { name: "Configuração", value: definition.label },
            { name: "De", value: shown(result.previous) },
            { name: "Para", value: shown(result.current) },
          ],
        };
      });
    }
    return { setting: rowOf(definition, result.current), changed: result.changed, warnings };
  }
}
