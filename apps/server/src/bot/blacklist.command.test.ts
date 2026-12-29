import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { banUser, createDb, grantRole, runMigrations, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../app.module.js";
import { parseEnv } from "../config/env.js";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { BlacklistService } from "../blacklist/blacklist.service.js";
import { DB_HANDLE } from "../db/db.module.js";
import { BLACKLIST_REPLIES } from "../domain/blacklist-command.js";
import { TIMELINE_PUBLISHER } from "../domain/timeline.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { BlacklistAddOptions, BlacklistCheckOptions, BlacklistCommand, BlacklistEntryAutocomplete, BlacklistRemoveOptions, type BlacklistCommandInteraction } from "./blacklist.command.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes do /blacklist não podem ser pulados");

const GUILD = "123456789012345678";
const UUID_ZERO = "00000000-0000-4000-8000-000000000000";

type Reply = { content: string };

/** Interação simulada: o que o comando usa, com as chamadas gravadas para provar efêmero e ordem do defer. */
function interaction(discordId: string, guildId: string | null = GUILD) {
  return {
    guildId,
    user: { id: discordId },
    deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
    editReply: vi.fn(async (_o: Reply) => undefined),
    reply: vi.fn(async (_o: Reply & { flags: MessageFlags.Ephemeral }) => undefined),
  };
}

function autocomplete(discordId: string, typed = "", guildId: string | null = GUILD) {
  return {
    guildId,
    user: { id: discordId },
    options: { getFocused: () => typed },
    respond: vi.fn(async (_c: { name: string; value: string }[]) => undefined),
  };
}

/** Texto que o usuário viu: o que foi editado na resposta ou, sem defer, na resposta direta. */
const said = (i: ReturnType<typeof interaction>) => i.editReply.mock.calls.at(-1)?.[0].content ?? i.reply.mock.calls.at(-1)?.[0].content;

describe.skipIf(!baseUrl)("/blacklist no Discord (TASK-114.04, BL8, Postgres real + Discord falso)", () => {
  let handle: DbHandle;
  let url = "";
  let command: BlacklistCommand;
  let autocompleter: BlacklistEntryAutocomplete;
  let staff: string;
  let admin: string;
  let member: string;
  let caller: string;
  let banned: string;
  let seq = 0;
  const nextDiscordId = () => `70000000000000${String(++seq).padStart(3, "0")}`;
  const timeline = new FakeTimelinePublisher();

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_blacklist_cmd`;
    target.pathname = `/${name}`;
    url = target.toString();
    const adminDb = createDb(baseUrl!, { max: 1 });
    await adminDb.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await adminDb.db.execute(sql.raw(`create database "${name}"`));
    await adminDb.close();
    await runMigrations(url);
    handle = createDb(url);

    const adminUser = await upsertUserByDiscordId(handle.db, { discordId: "70999000000000001", discordUsername: "admin.bl" });
    await grantRole(handle.db, adminUser.id, "admin");
    admin = adminUser.id;
    const staffId = nextDiscordId();
    const staffUser = await upsertUserByDiscordId(handle.db, { discordId: staffId, discordUsername: "staff.bl" });
    await grantRole(handle.db, staffUser.id, "staff");
    staff = staffId;
    const memberId = nextDiscordId();
    const memberUser = await upsertUserByDiscordId(handle.db, { discordId: memberId, discordUsername: "membro.bl" });
    await grantRole(handle.db, memberUser.id, "member");
    member = memberId;
    const callerId = nextDiscordId();
    const callerUser = await upsertUserByDiscordId(handle.db, { discordId: callerId, discordUsername: "caller.bl" });
    await grantRole(handle.db, callerUser.id, "caller");
    caller = callerId;
    const bannedId = nextDiscordId();
    const bannedUser = await upsertUserByDiscordId(handle.db, { discordId: bannedId, discordUsername: "banido.bl" });
    await grantRole(handle.db, bannedUser.id, "staff");
    expect((await banUser(handle.db, { userId: bannedUser.id, actorId: admin, reason: "teste" })).ok).toBe(true);
    banned = bannedId;

    const service = new BlacklistService(handle, timeline);
    command = new BlacklistCommand(service, handle, GUILD);
    autocompleter = new BlacklistEntryAutocomplete(handle, service, GUILD);
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  beforeEach(async () => {
    await handle.db.execute(sql`delete from blacklist_identifiers`);
    await handle.db.execute(sql`delete from blacklist_entries`);
  });

  const add = (who: string, opts: Partial<BlacklistAddOptions> = {}) =>
    command.onAdd([interaction(who) as unknown as BlacklistCommandInteraction], { nick: "Fulano", ...opts } as BlacklistAddOptions);

  it("staff adiciona: defer efêmero antes, resposta só para quem usou, e a entrada aparece no painel", async () => {
    const i = interaction(staff);
    await command.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Fulano Cmd", nota: "NOTA-CMD-1", mural: "Não paga" } as BlacklistAddOptions);
    expect(i.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(i.deferReply.mock.invocationCallOrder[0]!).toBeLessThan(i.editReply.mock.invocationCallOrder[0]!);
    expect(said(i)).toBe(BLACKLIST_REPLIES.added("Fulano Cmd"));
    const rows = await handle.db.execute(sql`select display_name, internal_note, public_text from blacklist_entries`);
    expect(rows).toEqual([expect.objectContaining({ display_name: "Fulano Cmd", internal_note: "NOTA-CMD-1", public_text: "Não paga" })]);
  });

  it("adicionar com @ guarda o id e o @ do Discord como identificadores", async () => {
    const i = interaction(staff);
    await command.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Com Arroba", membro: { id: "123000000000000001", username: "Arroba.Teste" } } as unknown as BlacklistAddOptions);
    const rows = await handle.db.execute(sql`select i.kind, i.value from blacklist_identifiers i`);
    expect(rows.map((r) => `${r.kind}=${r.value}`).sort()).toEqual(["discord_handle=Arroba.Teste", "discord_id=123000000000000001", "game_nick=Com Arroba"]);
  });

  it("duplicado: diz em qual entrada e por qual identificador já está", async () => {
    await add(staff, { nick: "Duplicado Cmd" });
    const again = interaction(staff);
    await command.onAdd([again as unknown as BlacklistCommandInteraction], { nick: "duplicado cmd" } as BlacklistAddOptions);
    expect(said(again)).toBe(BLACKLIST_REPLIES.conflict("game_nick", "Duplicado Cmd", "Duplicado Cmd"));
    expect(said(again)).toContain("nick do jogo");
  });

  it("mural longo demais é recusado com a mesma frase do painel, sem criar entrada", async () => {
    const i = interaction(staff);
    await command.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Longo", mural: "x".repeat(501) } as BlacklistAddOptions);
    expect(said(i)).toBe("O texto do mural pode ter no máximo 500 caracteres.");
    expect(await handle.db.execute(sql`select 1 from blacklist_entries`)).toHaveLength(0);
  });

  it("consultar mostra a nota interna (efêmero, só para quem gerencia) e identificadores", async () => {
    await add(staff, { nick: "Consulta Cmd", nota: "NOTAINTERNACONSULTA", mural: "Mural aqui" });
    const i = interaction(staff);
    await command.onCheck([i as unknown as BlacklistCommandInteraction], { nick: "Consulta Cmd" } as BlacklistCheckOptions);
    expect(i.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(said(i)).toContain("NOTAINTERNACONSULTA");
    expect(said(i)).toContain("Mural aqui");
    expect(said(i)).toContain("nick do jogo: Consulta Cmd");
  });

  it("consultar sem nick nem @ pede o alvo, e nick sem entrada diz que não há", async () => {
    const empty = interaction(staff);
    await command.onCheck([empty as unknown as BlacklistCommandInteraction], {} as BlacklistCheckOptions);
    expect(said(empty)).toBe(BLACKLIST_REPLIES.needTarget);
    const none = interaction(staff);
    await command.onCheck([none as unknown as BlacklistCommandInteraction], { nick: "Ninguem Cmd" } as BlacklistCheckOptions);
    expect(said(none)).toBe(BLACKLIST_REPLIES.noActiveEntries("Ninguem Cmd"));
  });

  it("tirar: a sugestão vem do autocomplete, o id escolhido tira a entrada, e repetir diz que já foi tirada", async () => {
    await add(staff, { nick: "Tirar Cmd" });
    const suggest = autocomplete(staff, "Tirar");
    await autocompleter.transformOptions(suggest as never);
    const [choice] = suggest.respond.mock.calls[0]![0];
    expect(choice).toEqual({ name: "Tirar Cmd", value: expect.any(String) });

    const i = interaction(staff);
    await command.onRemove([i as unknown as BlacklistCommandInteraction], { entrada: choice!.value } as BlacklistRemoveOptions);
    expect(said(i)).toBe(BLACKLIST_REPLIES.removed("Tirar Cmd"));

    const again = interaction(staff);
    await command.onRemove([again as unknown as BlacklistCommandInteraction], { entrada: choice!.value } as BlacklistRemoveOptions);
    expect(said(again)).toBe(BLACKLIST_REPLIES.alreadyRemoved);
  });

  it("tirar com texto que não é id, ou id que não existe, diz que a entrada não foi encontrada", async () => {
    for (const entrada of ["texto livre", UUID_ZERO]) {
      const i = interaction(staff);
      await command.onRemove([i as unknown as BlacklistCommandInteraction], { entrada } as BlacklistRemoveOptions);
      expect(said(i)).toBe(BLACKLIST_REPLIES.notFound);
    }
  });

  it("autocomplete: staff vê as entradas ativas; quem não gerencia recebe vazio, sem nome nenhum", async () => {
    await add(staff, { nick: "Visivel Cmd" });
    const allowed = autocomplete(staff, "");
    await autocompleter.transformOptions(allowed as never);
    expect(allowed.respond.mock.calls[0]![0].map((c) => c.name)).toContain("Visivel Cmd");

    for (const who of [member, caller, banned, "70999999999999999"]) {
      const denied = autocomplete(who, "");
      await autocompleter.transformOptions(denied as never);
      expect(denied.respond).toHaveBeenCalledWith([]);
    }
  });

  it("autocomplete de outro servidor não responde nada", async () => {
    await add(staff, { nick: "Outro Servidor" });
    const elsewhere = autocomplete(staff, "", "999999999999999999");
    await autocompleter.transformOptions(elsewhere as never);
    expect(elsewhere.respond).toHaveBeenCalledWith([]);
  });

  it.each([
    ["membro", () => member],
    ["caller", () => caller],
    ["banido", () => banned],
    ["sem conta", () => "70999999999999998"],
  ])("%s é recusado em todos os subcomandos, e nada é gravado", async (_label, who) => {
    const id = who();
    const i = interaction(id);
    await command.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Recusado Cmd" } as BlacklistAddOptions);
    expect(said(i)).toBe(id === banned ? BOT_BANNED_REPLY : BLACKLIST_REPLIES.notStaff);
    expect(i.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(await handle.db.execute(sql`select 1 from blacklist_entries`)).toHaveLength(0);
  });

  it("comando de outro servidor é recusado antes de qualquer trabalho", async () => {
    const i = interaction(staff, "999999999999999999");
    await command.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Outro" } as BlacklistAddOptions);
    expect(said(i)).toBe(BLACKLIST_REPLIES.wrongGuild);
    expect(await handle.db.execute(sql`select 1 from blacklist_entries`)).toHaveLength(0);
  });

  it("falha inesperada vira frase efêmera, sem derrubar o comando", async () => {
    const broken = new BlacklistCommand({ create: () => Promise.reject(new Error("banco fora")) } as unknown as BlacklistService, handle, GUILD);
    const i = interaction(staff);
    await expect(broken.onAdd([i as unknown as BlacklistCommandInteraction], { nick: "Falha" } as BlacklistAddOptions)).resolves.toBeUndefined();
    expect(said(i)).toBe(BLACKLIST_REPLIES.failed);
  });
});

describe("fiação do /blacklist com o bot ligado (TASK-114.04)", () => {
  it("o comando e o autocomplete montam com o BlacklistService do painel", async () => {
    const parsed = parseEnv({
      DISCORD_TOKEN: "a.b.c",
      GUILD_ID: GUILD,
      DATABASE_URL: "postgres://albion:albion@127.0.0.1:1/unused",
      NODE_ENV: "test",
      DISCORD_CLIENT_ID: "223456789012345678",
      DISCORD_CLIENT_SECRET: "secret",
      DISCORD_MEMBER_ROLE_ID: "323456789012345678",
      DISCORD_STAFF_CHANNEL_ID: "423456789012345678",
      DISCORD_EVENTS_CHANNEL_ID: "523456789012345678",
      DISCORD_WAITING_VOICE_CHANNEL_ID: "623456789012345678",
      DISCORD_EVENT_CATEGORY_ID: "723456789012345678",
      PUBLIC_URL: "http://localhost:3000",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(parsed.env, { bot: true, readApplicationFlags: async () => 0 })] }).compile();
    try {
      expect(moduleRef.get(BlacklistCommand, { strict: false })).toBeInstanceOf(BlacklistCommand);
      const inner = moduleRef.get(BlacklistCommand, { strict: false }) as unknown as { blacklist: unknown };
      expect(inner.blacklist).toBe(moduleRef.get(BlacklistService, { strict: false }));
      expect(moduleRef.get(TIMELINE_PUBLISHER, { strict: false })).toBeDefined();
      expect(moduleRef.get(DB_HANDLE, { strict: false })).toBeDefined();
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
