import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, HttpCode, NotFoundException, Param, Post, UseGuards } from "@nestjs/common";
import { blacklistBanPublicTextSchema, validateBanReason, type BanBlacklistView, type BanRoleRemovalView, type BanRoleView, type BanView } from "@albion-hub/shared";
import { Authorize, CurrentAuth, type AuthorizedRequest } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";

import { MemberBanService } from "../members/member-ban.service.js";

type Auth = AuthorizedRequest["auth"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Banir e desbanir jogador (TASK-050), e tentar de novo a remoção de cargos (TASK-113).
 *
 * Permissão: `ban`/`Ban`, um subject só desta ação — staff e admin. Não é `UserRole` de propósito:
 * banir não é mexer em papel, e a staff não ganha com isso nenhum poder sobre papéis. A permissão da
 * staff é provisória até a revisão de papéis (TASK-052).
 *
 * As recusas que importam (banir a si mesmo, banir o último admin, banir quem já está banido) moram no
 * repositório, dentro da transação — aqui só viram código HTTP. Se outro caminho chamar o serviço amanhã,
 * herda as mesmas travas em vez de repetir o `if`.
 */
@Controller("admin/members/:userId/ban")
export class MemberBanController {
  constructor(private readonly bans: MemberBanService) {}

  /**
   * Bane com motivo obrigatório. 200 com o banimento e o resumo da remoção de cargos: `roleRemoval.outcome`
   * diz se a passada terminou (`completed`), continua em segundo plano (`in_progress`) ou não rodou
   * (`bot_off`, `not_in_guild`, `discord_unavailable`). Falha do Discord **nunca** vira erro aqui: o banimento vale.
   */
  @Post()
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("ban", "Ban")
  async ban(
    @Param("userId") rawUserId: string,
    @Body() body: { reason?: unknown; publicText?: unknown },
    @CurrentAuth() auth: Auth,
  ): Promise<{ ban: BanView; roleRemoval: BanRoleRemovalView; blacklist: BanBlacklistView | null }> {
    const userId = parseUserId(rawUserId);
    const reason = validateBanReason(body?.reason);
    if (!reason.ok) throw new BadRequestException(reason.error);
    // Texto do mural é opcional e vem só do campo próprio (BL7): o motivo nunca vira mural sozinho.
    const publicText = blacklistBanPublicTextSchema.safeParse(body?.publicText ?? null);
    if (!publicText.success) throw new BadRequestException(publicText.error.issues[0]?.message ?? "Texto do mural inválido.");
    // Texto do mural é escrita na blacklist: quem não gere a lista não escreve nela, nem junto do banimento (TASK-052.02).
    if (publicText.data !== null && !auth.ability.can("manage", "Blacklist")) {
      throw new ForbiddenException("Só quem gere a blacklist escreve o texto do mural.");
    }

    const result = await this.bans.ban(userId, auth.user.id, reason.reason, publicText.data);
    if (!result.ok) {
      if (result.reason === "not_found") throw new NotFoundException("Usuário não encontrado.");
      if (result.reason === "self") throw new BadRequestException("Você não pode banir a si mesmo.");
      if (result.reason === "last_admin") throw new ConflictException("Não é possível banir o último admin.");
      if (result.reason === "protected_target") throw new ForbiddenException("Só um admin pode banir alguém com permissões da staff ou outro admin.");
      throw new ConflictException("Esse membro já está banido.");
    }

    const authorName = auth.user.displayName ?? auth.user.discordUsername;
    return {
      ban: { bannedAt: result.bannedAt.toISOString(), banReason: reason.reason, bannedByName: authorName },
      roleRemoval: result.roleRemoval,
      // Sem `blacklist:manage` a resposta não traz nada da blacklist (nomes de entradas, leftOut): TASK-052.02, item 10.
      blacklist: auth.ability.can("manage", "Blacklist") ? result.blacklist : null,
    };
  }

  /**
   * Tenta de novo tirar os cargos de um banido (TASK-113, item 4). Quem não está banido recebe recusa em português.
   * Mesma permissão e mesma hierarquia de banir: staff não mexe nos cargos de staff nem de admin.
   */
  @Post("roles/retry")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("ban", "Ban")
  async retryRoles(@Param("userId") rawUserId: string, @CurrentAuth() auth: Auth): Promise<{ roleRemoval: BanRoleRemovalView }> {
    const userId = parseUserId(rawUserId);
    const result = await this.bans.retryRoles(userId, auth.user.id);
    if (!result.ok) {
      if (result.reason === "not_found") throw new NotFoundException("Usuário não encontrado.");
      if (result.reason === "not_banned") throw new ConflictException("Esse membro não está banido, então não há cargos a tirar.");
      throw new ForbiddenException("Só um admin mexe nos cargos de alguém da staff ou de outro admin.");
    }
    return { roleRemoval: result.roleRemoval };
  }

  /**
   * Desbanir devolve o acesso: o desbanido entra de novo pelo login normal. Os cargos **não** voltam (BL3):
   * a resposta traz os que saíram no banimento, para a tela listar e alguém devolver conscientemente.
   */
  @Delete()
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("ban", "Ban")
  async unban(@Param("userId") rawUserId: string, @CurrentAuth() auth: Auth): Promise<{ removedRoles: BanRoleView[] }> {
    const userId = parseUserId(rawUserId);
    const result = await this.bans.unban(userId, auth.user.id);
    if (!result.ok) {
      if (result.reason === "not_found") throw new NotFoundException("Usuário não encontrado.");
      if (result.reason === "protected_target") throw new ForbiddenException("Só um admin desbane alguém com permissões da staff ou outro admin.");
      throw new ConflictException("Esse membro não está banido.");
    }
    return { removedRoles: result.removedRoles };
  }
}

function parseUserId(userId: string): string {
  if (!UUID.test(userId)) throw new BadRequestException("Usuário inválido.");
  return userId;
}
