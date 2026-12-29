import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { blacklistCreateBodySchema, blacklistEditBodySchema, UUID_PATTERN, type AppAbility, type BlacklistEntryView, type BlacklistMuralStatusView } from "@albion-hub/shared";
import { Authorize, CurrentAuth } from "../auth/authorize.js";
import { SameOriginGuard } from "../auth/same-origin.guard.js";
import type { AuthContext } from "../auth/session.service.js";
import { BlacklistService, type ConflictDetail } from "../blacklist/blacklist.service.js";
import { BLACKLIST_MURAL, type BlacklistMuralSource } from "../blacklist/blacklist-mural.token.js";

/** Contexto autenticado com a regra CASL do pedido (o guard põe `ability`). */
type AuthorizedAuth = AuthContext & { ability: AppAbility };

const STATUSES = ["active", "removed", "all"] as const;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/**
 * Blacklist de pessoas pela API (TASK-114.01, BL8). Só staff e admin: o subject `Blacklist` é concedido pela
 * capacidade `blacklist:manage`, então member e caller levam 403 em tudo. Leitura e escrita têm ações próprias
 * (`read`, `create`, `update`, `delete`), e a nota interna só sai para quem pode ler a blacklist.
 *
 * Quem tira a entrada de um banimento passa pela mesma hierarquia de desbanir (o serviço recusa com 403),
 * e tirar com a pessoa ainda banida é 409: é preciso desbanir antes.
 */
@Controller("admin/blacklist")
export class BlacklistController {
  constructor(
    private readonly blacklist: BlacklistService,
    @Inject(BLACKLIST_MURAL) private readonly mural: BlacklistMuralSource,
  ) {}

  /**
   * Situação do mural no Discord (TASK-114.03): ligado, desligado com o motivo, ou com erro em frase. Declarada antes de
   * `:id` de propósito: senão o Nest casaria `mural` como id de entrada. Mesma autorização da leitura da lista.
   */
  @Get("mural")
  @Authorize("read", "Blacklist")
  muralStatus(): { mural: BlacklistMuralStatusView } {
    return { mural: this.mural.status() };
  }

  /** Lista paginada. `q` busca por nome ou por qualquer identificador; `status` escolhe ativas, tiradas ou todas. */
  @Get()
  @Authorize("read", "Blacklist")
  async list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthorizedAuth,
  ): Promise<{ entries: BlacklistEntryView[]; nextCursor: string | null }> {
    const parsed = parseListQuery(query);
    return this.blacklist.list(parsed, auth.ability.can("read", "Blacklist"));
  }

  @Get(":id")
  @Authorize("read", "Blacklist")
  async get(@Param("id") rawId: string, @CurrentAuth() auth: AuthorizedAuth): Promise<{ entry: BlacklistEntryView }> {
    const entry = await this.blacklist.get(parseId(rawId), auth.ability.can("read", "Blacklist"));
    if (!entry) throw new NotFoundException("Entrada não encontrada.");
    return { entry };
  }

  /** Cadastro manual. 409 diz em qual entrada cada identificador já está (nome e id). */
  @Post()
  @UseGuards(SameOriginGuard)
  @Authorize("create", "Blacklist")
  async create(@Body() body: unknown, @CurrentAuth() auth: AuthContext): Promise<{ entry: BlacklistEntryView }> {
    const parsed = blacklistCreateBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    const result = await this.blacklist.create(auth.user.id, parsed.data);
    if (!result.ok) throw conflict(result.conflicts);
    return { entry: result.entry };
  }

  /** Edita nome, mural, nota e identificadores na mesma operação. Nunca fica sem identificador. */
  @Patch(":id")
  @UseGuards(SameOriginGuard)
  @Authorize("update", "Blacklist")
  async edit(@Param("id") rawId: string, @Body() body: unknown, @CurrentAuth() auth: AuthorizedAuth): Promise<{ entry: BlacklistEntryView }> {
    const id = parseId(rawId);
    const parsed = blacklistEditBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? "Dados inválidos.");
    const result = await this.blacklist.edit(auth.user.id, id, parsed.data, auth.ability.can("read", "Blacklist"));
    if (result.ok) return { entry: result.entry };
    switch (result.reason) {
      case "conflict":
        throw conflict(result.conflicts);
      case "not_found":
        throw new NotFoundException("Entrada não encontrada.");
      case "removed":
        throw new ConflictException("Essa entrada já foi tirada da blacklist, então não dá para editar.");
      case "unknown_identifier":
        throw new BadRequestException("Um dos identificadores não pertence a esta entrada.");
      case "same_identifier_in_both_lists":
        throw new BadRequestException("O mesmo identificador não pode ser tirado e incluído na mesma edição.");
      case "last_identifier":
        throw new BadRequestException("A entrada precisa de ao menos um identificador.");
      case "protected_target":
        throw new ForbiddenException("Só um admin mexe na nota ou nos identificadores de entrada de alguém da staff ou de outro admin.");
    }
  }

  /**
   * Tira a entrada da blacklist. Não apaga: a entrada fica como histórico, marcada com quem tirou e quando.
   * 403 se a entrada é vinculada a alguém da staff ou admin, por quem não é admin. 409 se a pessoa ainda está banida.
   */
  @Delete(":id")
  @HttpCode(200)
  @UseGuards(SameOriginGuard)
  @Authorize("delete", "Blacklist")
  async remove(@Param("id") rawId: string, @CurrentAuth() auth: AuthorizedAuth): Promise<{ entry: BlacklistEntryView }> {
    const result = await this.blacklist.remove(auth.user.id, parseId(rawId), auth.ability.can("read", "Blacklist"));
    if (result.ok) return { entry: result.entry };
    switch (result.reason) {
      case "not_found":
        throw new NotFoundException("Entrada não encontrada.");
      case "already_removed":
        throw new ConflictException("Essa entrada já foi tirada da blacklist.");
      case "protected_target":
        throw new ForbiddenException("Só um admin tira a entrada de alguém da staff ou de outro admin.");
      case "still_banned":
        throw new ConflictException("Essa pessoa ainda está banida. Desbana antes de tirar a entrada da blacklist.");
    }
  }
}

function parseId(raw: string): string {
  if (!UUID_PATTERN.test(raw)) throw new BadRequestException("Entrada inválida.");
  return raw;
}

function parseListQuery(query: Record<string, unknown>): { q?: string; status: (typeof STATUSES)[number]; cursor?: string; limit: number } {
  const q = typeof query.q === "string" && query.q.trim() !== "" ? query.q.trim().slice(0, 100) : undefined;
  const status = typeof query.status === "string" && (STATUSES as readonly string[]).includes(query.status) ? (query.status as (typeof STATUSES)[number]) : "active";
  let cursor: string | undefined;
  if (typeof query.cursor === "string" && query.cursor !== "") {
    if (!UUID_PATTERN.test(query.cursor)) throw new BadRequestException("Página inválida.");
    cursor = query.cursor;
  }
  const raw = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) throw new BadRequestException(`O limite de página vai de 1 a ${MAX_LIMIT}.`);
  return { q, status, cursor, limit: raw };
}

function conflict(conflicts: ConflictDetail[]): ConflictException {
  const first = conflicts[0]!;
  const message = `Este identificador já está na blacklist, em "${first.entry.displayName}".`;
  return new ConflictException({ statusCode: 409, message, conflicts });
}
