import { Controller, Get } from "@nestjs/common";
import type { AppVersion } from "@albion-hub/shared";
import { buildVersionInfo } from "../domain/version.js";

/**
 * `GET /api/version` (TASK-100): sem login, lido do ambiente a cada chamada. O deploy usa isto para
 * confirmar o commit no ar; o painel usa para mostrar versão e commit. Não entra no `/api/health`,
 * que o smoke da imagem compara por igualdade.
 */
@Controller("version")
export class VersionController {
  @Get()
  info(): AppVersion {
    return buildVersionInfo(process.env);
  }
}
