import "reflect-metadata";
import { banUser, createDb, grantRole, runMigrations, unbanUser, upsertUserByDiscordId, type DbHandle } from "@albion-hub/db";
import { MessageFlags } from "discord.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BOT_BANNED_REPLY } from "../auth/bot-actor.js";
import { EVENT_LATE_REPLIES } from "../domain/event-late-signup.js";
import { FakeTimelinePublisher } from "../timeline/fake-timeline.publisher.js";
import { EventCallInteractions } from "./event-call.interactions.js";
import { DEFAULT_EVENT_CALL_TIMING, EventCallLockService } from "./event-call-lock.service.js";
import { EventCommand } from "./event.command.js";
import { EventLateSignupInteractions } from "./event-late-signup.interactions.js";
import { EventSignupInteractions } from "./event-signup.interactions.js";
import { EventSummonService } from "./event-summon.service.js";
import { ImportMembersCommand } from "./import-members.command.js";
import { NickEmbedInteractions } from "./nick-embed.interactions.js";
import { ReferralCommand } from "./referral.command.js";
import { RegisterNickCommand } from "./register-nick.command.js";
import { emptyImportSummary, IMPORT_MEMBERS_REPLIES } from "../domain/member-import.js";
import { NICK_BUTTON_REPLIES } from "../domain/nick-embed.js";

const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl && process.env.CI) throw new Error("CI sem TEST_DATABASE_URL: testes de banido no bot não podem ser pulados");

const GUILD = "123456789012345678";
const CALL_CHANNEL = "888000000000000001";
const EVENT_ID = "11111111-2222-4333-8444-555555555555";
const REQUEST_ID = "66666666-7777-4888-8999-000000000000";
const TICKET_ID = "tk-112";
const SLOT_ID = "22222222-3333-4444-8555-666666666666";

type Role = "member" | "staff" | "caller" | "admin";

/** Interação falsa: guarda o que foi respondido, para provar a mensagem de recusa. */
function fakeInteraction(discordId: string) {
  const replies: string[] = [];
  return {
    interaction: {
      guildId: GUILD,
      user: { id: discordId, username: `u${discordId.slice(-3)}`, globalName: null, avatar: null },
      reply: vi.fn(async (o: { content: string; flags: MessageFlags.Ephemeral }) => void replies.push(o.content)),
      deferReply: vi.fn(async (_o: { flags: MessageFlags.Ephemeral }) => undefined),
      editReply: vi.fn(async (o: { content: string }) => void replies.push(o.content)),
      showModal: vi.fn(async () => undefined),
    },
    replies,
  };
}

/**
 * Efeitos que o banido não pode produzir. Todos são falsos e contam chamadas: a regra é "nada foi gravado",
 * então cada teste confere que nenhum deles foi tocado.
 */
function fakeEffects(ownerUserId: string) {
  const event = { id: EVENT_ID, code: "E-112", name: "Evento 112", status: "running", ownerUserId, voiceChannelId: CALL_CHANNEL };
  return {
    events: {
      list: vi.fn(async () => [event]),
      get: vi.fn(async () => event),
      transition: vi.fn(async () => ({ ok: true, event: { ...event, status: "finished" } })),
    },
    gateway: {
      setChannelConnectLock: vi.fn(async () => ({ failed: 0 })),
      listMembersInChannel: vi.fn(async () => []),
      sendDirectMessage: vi.fn(async () => undefined),
      mentionInChannel: vi.fn(async () => undefined),
    },
    summons: { summon: vi.fn(async () => ({ ok: false, reason: "denied" as const })) },
    importer: { import: vi.fn(async () => emptyImportSummary()) },
    registration: { registerFromDiscord: vi.fn(async () => ({ result: { ok: true }, userId: "novo" })) },
    referrals: { declareByDiscordId: vi.fn(async () => ({})) },
    accounts: { ensureFromDiscord: vi.fn(async () => ({ user: { id: "novo" }, created: true })) },
    decisions: {
      approve: vi.fn(async () => ({ ok: true, request: { status: "approved", nick: "Nick112" } })),
      reject: vi.fn(async () => ({ ok: true, request: { status: "rejected", nick: "Nick112" } })),
    },
    embeds: { sync: vi.fn(async () => undefined) },
    signups: { leave: vi.fn(async () => ({ ok: true })), join: vi.fn(), addLate: vi.fn() },
    questions: {
      ticket: vi.fn(() => ticket),
      resolveTicket: vi.fn(),
      markHandled: vi.fn(),
    },
    timeline: new FakeTimelinePublisher(),
  };
}

const ticket = {
  id: TICKET_ID,
  eventId: EVENT_ID,
  eventName: "Evento 112",
  people: [{ discordUserId: "700000000000000777", displayName: "Fulano" }],
  accepted: new Set<string>(),
  resolved: false,
};

/**
 * Banido não age pelo bot (TASK-112). Banco real para as contas e os papéis, e efeitos falsos para ver se
 * algo foi tentado. Cada comando e botão tem o caso do banido (não grava nada), e o desbanido volta a agir.
 */
describe.skipIf(!baseUrl)("banido não age pelo bot (TASK-112)", () => {
  let handle: DbHandle;
  let boss: { id: string };
  let accountSeq = 0;

  beforeAll(async () => {
    const target = new URL(baseUrl!);
    const name = `${target.pathname.slice(1)}_bot_banned_actor`;
    target.pathname = `/${name}`;
    const admin = createDb(baseUrl!, { max: 1 });
    await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
    await admin.db.execute(sql.raw(`create database "${name}"`));
    await admin.close();
    await runMigrations(target.toString());
    handle = createDb(target.toString());
    // Admin ativo que assina os banimentos: `banUser` recusa banir o último admin.
    boss = await upsertUserByDiscordId(handle.db, { discordId: "830000000000000001", discordUsername: "boss" });
    await grantRole(handle.db, boss.id, "admin");
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  /** Conta nova com os papéis dados; devolve o snowflake para a interação (contador próprio: um teste cria várias). */
  async function userWith(...roles: Role[]): Promise<{ discordId: string; id: string }> {
    const discordId = `84${String(++accountSeq).padStart(16, "0")}`;
    const user = await upsertUserByDiscordId(handle.db, { discordId, discordUsername: `u${accountSeq}` });
    for (const role of roles) await grantRole(handle.db, user.id, role);
    return { discordId, id: user.id };
  }

  async function ban(userId: string): Promise<void> {
    const res = await banUser(handle.db, { userId, actorId: boss.id, reason: "motivo de teste 112" });
    // `bannedAt` é o instante gravado no banimento (TASK-113): o teste só confere o que é do banimento em si.
    expect(res).toEqual({ ok: true, discordId: expect.any(String), sessionsRevoked: expect.any(Number), bannedAt: expect.any(Date), blacklist: expect.any(Object) });
  }

  // ---- /evento ----

  it.each<[string, Role[]]>([
    ["staff", ["member", "staff"]],
    ["caller dono do evento", ["member", "caller"]],
  ])("/evento encerrar: %s banido não aplica transição", async (_label, roles) => {
    const actor = await userWith(...roles);
    const fx = fakeEffects(actor.id);
    const command = new EventCommand(fx.events as never, handle, GUILD, fx.embeds as never);
    await ban(actor.id);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await command.onFinish([interaction as never], {});
    expect(fx.events.transition).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("/evento: desbanido volta a encerrar o evento sem reiniciar nada", async () => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    const command = new EventCommand(fx.events as never, handle, GUILD, fx.embeds as never);
    await ban(actor.id);
    await unbanUser(handle.db, actor.id);
    const { interaction } = fakeInteraction(actor.discordId);
    await command.onFinish([interaction as never], {});
    expect(fx.events.transition).toHaveBeenCalledTimes(1);
  });

  // ---- /importar-membros ----

  it("/importar-membros: admin banido não importa, mesmo com o papel admin gravado", async () => {
    const actor = await userWith("member", "admin");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const command = new ImportMembersCommand(fx.importer as never, handle, GUILD);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await command.onImport([interaction as never]);
    expect(fx.importer.import).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
    expect(replies).not.toContain(IMPORT_MEMBERS_REPLIES.notAdmin);
  });

  it("/importar-membros: admin desbanido importa", async () => {
    const actor = await userWith("member", "admin");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    await unbanUser(handle.db, actor.id);
    const command = new ImportMembersCommand(fx.importer as never, handle, GUILD);
    const { interaction } = fakeInteraction(actor.discordId);
    await command.onImport([interaction as never]);
    expect(fx.importer.import).toHaveBeenCalledTimes(1);
  });

  // ---- /indicacao e /registrar ----

  it("/indicacao: banido não declara indicação nem cria conta", async () => {
    const actor = await userWith("member");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const command = new ReferralCommand(fx.referrals as never, fx.accounts as never, handle, GUILD);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await command.onReferral([interaction as never], { indicado_por: { id: "700000000000000888", username: "indicador", globalName: null } });
    expect(fx.accounts.ensureFromDiscord).not.toHaveBeenCalled();
    expect(fx.referrals.declareByDiscordId).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("/indicacao: quem nunca teve conta segue e a conta nasce no comando (fluxo de sempre)", async () => {
    const fx = fakeEffects("nenhum");
    const command = new ReferralCommand(fx.referrals as never, fx.accounts as never, handle, GUILD);
    const { interaction } = fakeInteraction("850000000000000042");
    await command.onReferral([interaction as never], { indicado_por: { id: "700000000000000888", username: "indicador", globalName: null } });
    expect(fx.accounts.ensureFromDiscord).toHaveBeenCalledTimes(1);
  });

  it("/registrar: banido não troca nick", async () => {
    const actor = await userWith("member");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const command = new RegisterNickCommand(fx.registration as never, fx.referrals as never, handle, GUILD);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await command.onRegister([interaction as never], { nick: "NovoNick", indicado_por: undefined });
    expect(fx.registration.registerFromDiscord).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  // ---- botões de aprovação de nick ----

  it("aprovar nick: staff banido não aprova", async () => {
    const actor = await userWith("member", "staff");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const nick = new NickEmbedInteractions(fx.decisions as never, fx.embeds as never, handle);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await nick.onApprove([interaction as never], REQUEST_ID);
    expect(fx.decisions.approve).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("recusar nick: staff banido não abre o modal nem recusa", async () => {
    const actor = await userWith("member", "staff");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const nick = new NickEmbedInteractions(fx.decisions as never, fx.embeds as never, handle);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await nick.onReject([interaction as never], REQUEST_ID);
    expect(interaction.showModal).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("envio do modal de recusa: staff banido não recusa, mesmo que tenha aberto o modal antes", async () => {
    const actor = await userWith("member", "staff");
    const fx = fakeEffects(actor.id);
    const nick = new NickEmbedInteractions(fx.decisions as never, fx.embeds as never, handle);
    // Abriu o modal enquanto ainda era staff ativa; o banimento chega antes do envio.
    await ban(actor.id);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    Object.assign(interaction, { fields: { getTextInputValue: () => "motivo de recusa válido" } });
    await nick.onRejectSubmit([interaction as never], REQUEST_ID);
    expect(fx.decisions.reject).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("aprovar nick: staff desbanido volta a aprovar (e quem não é staff continua recusado como antes)", async () => {
    const staff = await userWith("member", "staff");
    const fx = fakeEffects(staff.id);
    const member = await userWith("member");
    await ban(staff.id);
    await unbanUser(handle.db, staff.id);
    const nick = new NickEmbedInteractions(fx.decisions as never, fx.embeds as never, handle);
    const ok = fakeInteraction(staff.discordId);
    await nick.onApprove([ok.interaction as never], REQUEST_ID);
    expect(fx.decisions.approve).toHaveBeenCalledTimes(1);
    const notStaff = fakeInteraction(member.discordId);
    await nick.onApprove([notStaff.interaction as never], REQUEST_ID);
    expect(notStaff.replies).toEqual([NICK_BUTTON_REPLIES.notStaff]);
  });

  // ---- botões da call (finalizar, chamar, fechar, abrir) ----
  /** Serviço de fechar e abrir com o mesmo Discord falso: a asserção continua sobre `setChannelConnectLock`. */
  const callLockOf = (fx: ReturnType<typeof fakeEffects>) => new EventCallLockService(fx.events as never, {} as never, handle, fx.gateway as never, fx.timeline, DEFAULT_EVENT_CALL_TIMING);

  it.each([
    ["finalizar", "onFinish"],
    ["chamar quem falta", "onSummon"],
    ["fechar a call", "onLock"],
    ["abrir a call", "onUnlock"],
  ] as const)("menu da call, %s: caller banido não grava nada", async (_label, method) => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const calls = new EventCallInteractions(fx.events as never, handle, callLockOf(fx), fx.timeline, fx.summons as never);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await calls[method]([interaction as never], EVENT_ID);
    expect(fx.events.transition).not.toHaveBeenCalled();
    expect(fx.gateway.setChannelConnectLock).not.toHaveBeenCalled();
    expect(fx.summons.summon).not.toHaveBeenCalled();
    expect(fx.timeline.entries).toEqual([]);
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("menu da call: staff banida que não é dona também não fecha a call", async () => {
    const actor = await userWith("member", "staff");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const calls = new EventCallInteractions(fx.events as never, handle, callLockOf(fx), fx.timeline, fx.summons as never);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await calls.onLock([interaction as never], EVENT_ID);
    expect(fx.gateway.setChannelConnectLock).not.toHaveBeenCalled();
    expect(fx.timeline.entries).toEqual([]);
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  it("menu da call: caller desbanido fecha a call de novo", async () => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    await unbanUser(handle.db, actor.id);
    const calls = new EventCallInteractions(fx.events as never, handle, callLockOf(fx), fx.timeline, fx.summons as never);
    const { interaction } = fakeInteraction(actor.discordId);
    await calls.onLock([interaction as never], EVENT_ID);
    expect(fx.gateway.setChannelConnectLock).toHaveBeenCalledTimes(1);
  });

  // ---- pergunta de quem entrou no meio da call ----

  it.each([
    ["inscrever (abre as roles)", (c: EventLateSignupInteractions, i: unknown) => c.onAdd([i as never], TICKET_ID, "700000000000000777")],
    ["escolher a role", (c: EventLateSignupInteractions, i: unknown) => c.onRole([i as never], TICKET_ID, "700000000000000777", SLOT_ID)],
    ["ignorar", (c: EventLateSignupInteractions, i: unknown) => c.onIgnore([i as never], TICKET_ID)],
  ])("pergunta no meio da call, %s: caller banido não grava nada", async (_label, click) => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const late = new EventLateSignupInteractions(fx.events as never, fx.questions as never, handle, fx.timeline, fx.signups as never);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await click(late, interaction);
    expect(fx.signups.addLate).not.toHaveBeenCalled();
    expect(fx.questions.resolveTicket).not.toHaveBeenCalled();
    expect(fx.questions.markHandled).not.toHaveBeenCalled();
    expect(fx.timeline.entries).toEqual([]);
    expect(replies).toEqual([BOT_BANNED_REPLY]);
    expect(replies).not.toContain(EVENT_LATE_REPLIES.notRegistered);
  });

  it("pergunta no meio da call: ban entre abrir a pergunta e escolher a role não inscreve", async () => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    const late = new EventLateSignupInteractions(fx.events as never, fx.questions as never, handle, fx.timeline, fx.signups as never);
    // Pergunta aberta antes do banimento: o clique da role chega depois dele.
    await ban(actor.id);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await late.onRole([interaction as never], TICKET_ID, "700000000000000777", SLOT_ID);
    expect(fx.signups.addLate).not.toHaveBeenCalled();
    expect(replies).toEqual([BOT_BANNED_REPLY]);
  });

  // ---- botões de inscrição e saída do evento ----

  it("sair do evento: banido não sai (e não há reembolso gravado)", async () => {
    const actor = await userWith("member");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const signup = new EventSignupInteractions(fx.signups as never, fx.embeds as never, handle, { ensureFromDiscord: vi.fn() } as never);
    const { interaction, replies } = fakeInteraction(actor.discordId);
    await signup.onLeave([interaction as never], EVENT_ID);
    expect(fx.signups.leave).not.toHaveBeenCalled();
    expect(replies.join("\n")).toContain("banida da comunidade");
  });

  // ---- serviço de chamado usado também pelo painel ----

  it("chamado pelo painel com ator banido: recusa como denied e não manda nada", async () => {
    const actor = await userWith("member", "caller");
    const fx = fakeEffects(actor.id);
    await ban(actor.id);
    const service = new EventSummonService(fx.events as never, handle, fx.gateway as never, fx.timeline, GUILD, () => new Date());
    await expect(service.summon(EVENT_ID, actor.id)).resolves.toEqual({ ok: false, reason: "denied" });
    expect(fx.gateway.sendDirectMessage).not.toHaveBeenCalled();
    expect(fx.timeline.entries).toEqual([]);
  });
});
