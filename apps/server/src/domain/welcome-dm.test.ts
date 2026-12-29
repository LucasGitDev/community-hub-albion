import { NICK_MAX_LENGTH, NICK_MIN_LENGTH } from "@albion-hub/shared";
import { describe, expect, it } from "vitest";
import { buildWelcomeEmbed, escapeDiscordText, shouldSendWelcome, WELCOME_NICK_MODAL, WELCOME_REGISTER_BUTTON, WELCOME_REPLIES } from "./welcome-dm.js";

const PUBLIC_URL = "https://painel.exemplo.com";
const everything = (view: ReturnType<typeof buildWelcomeEmbed>) =>
  [view.title, view.description ?? "", ...view.fields.flatMap((f) => [f.name, f.value])].join("\n");

describe("embed de boas-vindas no privado (TASK-120, NJ5)", () => {
  it("título com o nome do servidor e o que fazer primeiro, em PT-BR", () => {
    const view = buildWelcomeEmbed({ guildName: "Ravens", publicUrl: PUBLIC_URL });
    expect(view.title).toBe("Boas-vindas a Ravens");
    const text = everything(view);
    expect(text).toContain("nick do seu personagem do Albion");
    expect(text).toContain("nick do seu personagem");
  });

  it("explica o depois: aprovação, apelido vira o nick e cargo Membro libera o acesso", () => {
    const text = everything(buildWelcomeEmbed({ guildName: "Ravens", publicUrl: PUBLIC_URL }));
    expect(text).toContain("A staff aprova");
    expect(text).toContain("apelido no servidor vira o nick do jogo");
    expect(text).toContain("cargo Membro");
  });

  it("próximos passos com o link do painel e a linha do /registrar no servidor", () => {
    const text = everything(buildWelcomeEmbed({ guildName: "Ravens", publicUrl: PUBLIC_URL }));
    expect(text).toContain("Inscreva-se nos eventos");
    expect(text).toContain(PUBLIC_URL);
    expect(text).toContain("/registrar");
  });

  it("sem PUBLIC_URL configurada, o embed não cita link nenhum", () => {
    const text = everything(buildWelcomeEmbed({ guildName: "Ravens", publicUrl: null }));
    expect(text).toContain("acompanhe sua prata no painel.");
    expect(text).not.toContain("http");
  });

  it("um botão de registrar com customId fixo, sem sufixo de estado", () => {
    const view = buildWelcomeEmbed({ guildName: "Ravens", publicUrl: PUBLIC_URL });
    expect(view.buttons).toEqual([{ customId: WELCOME_REGISTER_BUTTON, label: "Registrar meu nick", style: "primary" }]);
    expect(WELCOME_REGISTER_BUTTON).toBe("welcome/register-nick");
  });

  it("respeita os limites do Discord para título, descrição, nomes e valores", () => {
    const view = buildWelcomeEmbed({ guildName: "G".repeat(300), publicUrl: PUBLIC_URL });
    expect(view.title.length).toBeLessThanOrEqual(256);
    expect((view.description ?? "").length).toBeLessThanOrEqual(4096);
    for (const field of view.fields) {
      expect(field.name.length).toBeLessThanOrEqual(256);
      expect(field.value.length).toBeLessThanOrEqual(1024);
    }
    expect(everything(view).length).toBeLessThanOrEqual(6000);
  });

  it("escapa o nome do servidor: markdown e menções não viram formatação nem notificação", () => {
    const view = buildWelcomeEmbed({ guildName: "*Cool* @everyone <@1>", publicUrl: PUBLIC_URL });
    expect(view.title).toBe("Boas-vindas a \\*Cool\\* \\@everyone \\<\\@1\\>");
    expect(view.title).not.toMatch(/(^|[^\\])\*/);
  });

  it("não usa emoji como enfeite", () => {
    expect(everything(buildWelcomeEmbed({ guildName: "Ravens", publicUrl: PUBLIC_URL }))).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe("escapeDiscordText", () => {
  it("escapa os caracteres de formatação e de menção", () => {
    expect(escapeDiscordText("a*b_c~d`e|f>g[h](i)j@k<l>m\\n")).toBe("a\\*b\\_c\\~d\\`e\\|f\\>g\\[h\\]\\(i\\)j\\@k\\<l\\>m\\\\n");
  });

  it("deixa texto comum como está", () => {
    expect(escapeDiscordText("Ravens Guild 2")).toBe("Ravens Guild 2");
  });
});

describe("quem recebe a mensagem de boas-vindas (TASK-120, NJ6)", () => {
  const base = { isBot: false, inConfiguredGuild: true, actor: "unregistered" as const, hasApprovedNick: false, hasPendingRequest: false };

  it("recebe quem entrou, é humano, não tem conta ainda", () => {
    expect(shouldSendWelcome(base)).toBe(true);
  });

  it("recebe quem tem conta mas nem nick aprovado nem pedido pendente", () => {
    expect(shouldSendWelcome({ ...base, actor: "ok" })).toBe(true);
  });

  it("não recebe bot", () => {
    expect(shouldSendWelcome({ ...base, isBot: true })).toBe(false);
  });

  it("não recebe quem entrou em outro servidor", () => {
    expect(shouldSendWelcome({ ...base, inConfiguredGuild: false })).toBe(false);
  });

  it("não recebe banido", () => {
    expect(shouldSendWelcome({ ...base, actor: "banned" })).toBe(false);
  });

  it("não recebe quem já tem nick aprovado", () => {
    expect(shouldSendWelcome({ ...base, actor: "ok", hasApprovedNick: true })).toBe(false);
  });

  it("não recebe quem tem pedido pendente", () => {
    expect(shouldSendWelcome({ ...base, actor: "ok", hasPendingRequest: true })).toBe(false);
  });
});

describe("formulário do nick e respostas (TASK-120, AC#2 e AC#5)", () => {
  it("campo de nick com os limites da regra do jogo e rótulo e exemplo claros", () => {
    expect(WELCOME_NICK_MODAL.field.minLength).toBe(NICK_MIN_LENGTH);
    expect(WELCOME_NICK_MODAL.field.maxLength).toBe(NICK_MAX_LENGTH);
    expect(WELCOME_NICK_MODAL.field.label).toBe("Nick do personagem");
    expect(WELCOME_NICK_MODAL.field.placeholder).toContain("Ravenmoor");
    expect(WELCOME_NICK_MODAL.customId).toBe("welcome/nick-modal");
  });

  it("frases de recusa: fora do servidor, falha na consulta e dica de nova tentativa", () => {
    expect(WELCOME_REPLIES.notMember).toContain("Você não está no servidor");
    expect(WELCOME_REPLIES.memberCheckFailed).toContain("Tente de novo");
    expect(WELCOME_REPLIES.retryHint).toContain("Registrar meu nick");
  });
});
