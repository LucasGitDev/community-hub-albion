import { BadRequestException, ConflictException, Controller, Get, HttpCode, Inject, NotFoundException, Optional, Param, Post, Res, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { listNickSyncFailures, type DbHandle } from "@albion-hub/db";
import type { NickSyncFailurePerson, NickSyncRetryResult } from "@albion-hub/shared";
import type { Response } from "express";
import { Authorize, CurrentAuth } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import type { AuthContext } from "../auth/session.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { toNickSyncPersons } from "./nick-sync-view.js";
import { NICK_SYNC_RETRIER, type NickSyncRetrier } from "./nick-sync-retrier.token.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Não aplicado no Discord (TASK-106): lista e nova tentativa, com a mesma permissão de quem decide nick. */
@Controller("staff/nick-sync-failures")
export class StaffNickSyncController {
  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    // Opcional de propósito: sem bot a lista continua abrindo e só a nova tentativa responde 503 (ver o retry).
    @Optional() @Inject(NICK_SYNC_RETRIER) private readonly retrier: NickSyncRetrier | null = null,
  ) {}

  @Get()
  @Authorize("approve", "MemberRequest")
  async list(@Res({ passthrough: true }) res: Response): Promise<{ people: NickSyncFailurePerson[] }> {
    res.setHeader("Cache-Control", "no-store");
    return { people: toNickSyncPersons(await listNickSyncFailures(this.handle.db)) };
  }

  /** Tenta de novo apelido e cargo de uma pessoa. Devolve o que sobrou (null = aplicado tudo). */
  @Post(":userId/retry")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("approve", "MemberRequest")
  async retry(@Param("userId") userId: string, @CurrentAuth() auth: AuthContext): Promise<{ person: NickSyncFailurePerson | null; results: NickSyncRetryResult[] }> {
    if (!UUID.test(userId)) throw new BadRequestException("Membro inválido.");
    if (!this.retrier) throw new ServiceUnavailableException("O bot está desligado: não dá para aplicar no Discord agora. Ligue o bot e tente de novo.");
    const result = await this.retrier.retry(userId, auth.user.id);
    if (!result.ok) {
      if (result.reason === "not_found") throw new NotFoundException("Membro não encontrado.");
      throw new ConflictException("Esse membro está banido: o cargo Membro não é dado enquanto durar o banimento.");
    }
    return { person: result.person, results: result.results };
  }
}
