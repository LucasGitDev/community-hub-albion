import { BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, Inject, Logger, NotFoundException, Param, Put, Body, UseGuards } from "@nestjs/common";
import { grantRoleDetailed, listUsersWithRoles, readCapabilityNames, replaceCapabilities, revokeRoleDetailed, userExists, type DbHandle, type UserWithRoles } from "@albion-hub/db";
import { CAPABILITY_BY_NAME, capabilityRequirementErrors, isRole, type Role } from "@albion-hub/shared";
import { z } from "zod";
import { Authorize, CurrentAuth } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import type { AuthContext } from "../auth/session.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { TIMELINE_PUBLISHER, type TimelineDetail, type TimelinePublisher } from "../domain/timeline.js";
import { loadTimelinePeople, publishAfterCommit } from "../timeline/timeline-people.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `member` é a base de todo usuário logado e não é gerenciável aqui. */
const MANAGEABLE_ROLES = ["caller", "staff", "admin"] as const satisfies readonly Role[];

/** Corpo da substituição: o conjunto inteiro (PF1). Nome desconhecido é recusado com o nome, não ignorado. */
const capabilitiesBodySchema = z.object({ capabilities: z.array(z.string().min(1).max(64)).max(200) });

/** Rótulo do catálogo para a timeline e para o painel. Nome sem rótulo (não deveria haver) aparece como está. */
const labelOf = (name: string): string => CAPABILITY_BY_NAME.get(name)?.label ?? name;

function parseTarget(userId: string, role: string): { userId: string; role: Role } {
  if (!UUID.test(userId)) throw new BadRequestException("Usuário inválido.");
  if (!isRole(role) || !(MANAGEABLE_ROLES as readonly string[]).includes(role)) throw new BadRequestException("Papel inválido.");
  return { userId, role };
}

function parseUserId(userId: string): string {
  if (!UUID.test(userId)) throw new BadRequestException("Usuário inválido.");
  return userId;
}

/** Gestão de papéis e de permissões por pessoa por admin (TASK-011, TASK-052.02). */
@Controller("admin/users")
export class AdminUsersController {
  private readonly logger = new Logger("AdminUsers");

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(TIMELINE_PUBLISHER) private readonly timeline: TimelinePublisher,
  ) {}

  @Get()
  @Authorize("read", "UserRole")
  async list(): Promise<{ users: UserWithRoles[] }> {
    return { users: await listUsersWithRoles(this.handle.db) };
  }

  /** Conjunto de capacidades gravado para a pessoa. Só admin (PF5). */
  @Get(":userId/capabilities")
  @Authorize("read", "UserRole")
  async getCapabilities(@Param("userId") rawUserId: string): Promise<{ capabilities: string[] }> {
    const userId = parseUserId(rawUserId);
    if (!(await userExists(this.handle.db, userId))) throw new NotFoundException("Usuário não encontrado.");
    return { capabilities: await readCapabilityNames(this.handle.db, userId) };
  }

  /**
   * Substitui o conjunto inteiro (PF1). Só admin concede e tira (PF5): nenhuma capacidade dá `UserRole`, então
   * quem tem todas leva 403. Sem mudança, não grava nem publica.
   */
  @Put(":userId/capabilities")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "UserRole")
  async setCapabilities(@Param("userId") rawUserId: string, @Body() body: unknown, @CurrentAuth() auth: AuthContext): Promise<{ capabilities: string[] }> {
    const userId = parseUserId(rawUserId);
    const parsed = capabilitiesBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Envie { capabilities: string[] }.");
    const unknown = parsed.data.capabilities.filter((name) => !CAPABILITY_BY_NAME.has(name));
    if (unknown.length > 0) throw new BadRequestException(`Capacidade desconhecida: ${unknown.join(", ")}.`);
    // Capacidade que precisa de outra (`requires`) não vai sem ela: a tela não funciona e a leitura não se esconde por trás.
    const missing = capabilityRequirementErrors(parsed.data.capabilities);
    if (missing.length > 0) throw new BadRequestException(missing.join(" "));
    const result = await replaceCapabilities(this.handle.db, { userId, actorId: auth.user.id, capabilities: parsed.data.capabilities });
    if (!result.ok) {
      if (result.reason === "not_found") throw new NotFoundException("Usuário não encontrado.");
      throw new ConflictException("Só quem tem papel de membro recebe permissões.");
    }
    if (result.added.length > 0 || result.removed.length > 0) {
      await this.publishCapabilities(userId, result.added, result.removed, auth.user.id);
    }
    return { capabilities: await readCapabilityNames(this.handle.db, userId) };
  }

  @Put(":userId/roles/:role")
  @HttpCode(204)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "UserRole")
  async grant(@Param("userId") rawUserId: string, @Param("role") rawRole: string, @CurrentAuth() auth: AuthContext): Promise<void> {
    const { userId, role } = parseTarget(rawUserId, rawRole);
    if (!(await userExists(this.handle.db, userId))) throw new NotFoundException("Usuário não encontrado.");
    // Conceder de novo o que já existe não muda nada, então também não aparece na timeline (TASK-077).
    const change = await grantRoleDetailed(this.handle.db, userId, role, auth.user.id);
    if (change.granted) await this.publishRole("account.role_granted", "Papel concedido", userId, role, auth.user.id, change.capabilitiesAdded, []);
  }

  @Delete(":userId/roles/:role")
  @HttpCode(204)
  @UseGuards(SameOriginGuard)
  @Authorize("update", "UserRole")
  async revoke(@Param("userId") rawUserId: string, @Param("role") rawRole: string, @CurrentAuth() auth: AuthContext): Promise<void> {
    const { userId, role } = parseTarget(rawUserId, rawRole);
    if (!(await userExists(this.handle.db, userId))) throw new NotFoundException("Usuário não encontrado.");
    const change = await revokeRoleDetailed(this.handle.db, userId, role);
    if (change.result === "last_admin") throw new ConflictException("Não é possível remover o último admin.");
    if (change.result === "revoked") await this.publishRole("account.role_revoked", "Papel removido", userId, role, auth.user.id, [], change.capabilitiesRemoved);
  }

  private publishRole(
    action: "account.role_granted" | "account.role_revoked",
    verb: string,
    userId: string,
    role: Role,
    actorId: string,
    added: readonly string[],
    removed: readonly string[],
  ): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId, userId]);
      const target = people.target(userId);
      return { action, summary: `${verb}: ${role} para ${target.name}`, actor: people.actor(actorId), target, details: [{ name: "Papel", value: role }, ...capabilityDetails(added, removed)] };
    });
  }

  private publishCapabilities(userId: string, added: readonly string[], removed: readonly string[], actorId: string): Promise<void> {
    return publishAfterCommit(this.timeline, this.logger, async () => {
      const people = await loadTimelinePeople(this.handle.db, [actorId, userId]);
      const target = people.target(userId);
      return {
        action: "account.capabilities_changed",
        summary: `Permissões alteradas: ${target.name}`,
        actor: people.actor(actorId),
        target,
        details: capabilityDetails(added, removed),
      };
    });
  }
}

/** Linhas "Entrou" e "Saiu" com os rótulos do catálogo. Vazio quando não mudou nada. */
function capabilityDetails(added: readonly string[], removed: readonly string[]): TimelineDetail[] {
  const details: TimelineDetail[] = [];
  if (added.length > 0) details.push({ name: "Entrou", value: added.map(labelOf).join(", ") });
  if (removed.length > 0) details.push({ name: "Saiu", value: removed.map(labelOf).join(", ") });
  return details;
}
