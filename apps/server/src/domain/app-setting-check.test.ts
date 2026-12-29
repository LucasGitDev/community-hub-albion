import { describe, expect, it } from "vitest";
import { appSettingDefinition } from "@albion-hub/shared";
import { checkSettingValue } from "./app-setting-check.js";

const def = (key: string) => appSettingDefinition(key)!;

describe("checkSettingValue (TASK-122, item 7)", () => {
  it("cargo @everyone, gerenciado e com Administrador são recusados", () => {
    const role = def("DISCORD_MEMBER_ROLE_ID");
    expect(checkSettingValue(role, { kind: "role", everyone: true })).toMatchObject({ ok: false });
    expect(checkSettingValue(role, { kind: "role", managed: true })).toMatchObject({ ok: false });
    expect(checkSettingValue(role, { kind: "role", administrator: true })).toMatchObject({ ok: false });
  });

  it("cargo acima do bot grava com aviso", () => {
    const res = checkSettingValue(def("DISCORD_MEMBER_ROLE_ID"), { kind: "role", aboveBot: true });
    expect(res).toMatchObject({ ok: true });
    expect(res.ok && res.warnings[0]).toContain("acima do cargo do bot");
  });

  it("mural da blacklist visível para todos não avisa: quem vê o canal vê os nomes, é o propósito dele", () => {
    const res = checkSettingValue(def("DISCORD_BLACKLIST_CHANNEL_ID"), { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: true });
    expect(res).toEqual({ ok: true, warnings: [] });
  });

  it("item que o bot não vê (50001) grava com aviso de acesso, sem recusar", () => {
    const res = checkSettingValue(def("DISCORD_STAFF_CHANNEL_ID"), { kind: "unseen" });
    expect(res).toMatchObject({ ok: true });
    expect(res.ok && res.warnings.join(" ")).toContain("não consegue ver este item");
  });

  it("tipo errado e item inexistente são recusados", () => {
    expect(checkSettingValue(def("DISCORD_STAFF_CHANNEL_ID"), { kind: "voice_channel" })).toMatchObject({ ok: false });
    expect(checkSettingValue(def("DISCORD_STAFF_CHANNEL_ID"), null)).toMatchObject({ ok: false });
  });

  it("canal sensível visível para @everyone avisa; canal privado não", () => {
    const staff = def("DISCORD_STAFF_CHANNEL_ID");
    const open = checkSettingValue(staff, { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: true });
    expect(open.ok && open.warnings.join(" ")).toContain("visível para todos");
    const closed = checkSettingValue(staff, { kind: "text_channel", botCanView: true, botCanSend: true, everyoneCanView: false });
    expect(closed).toEqual({ ok: true, warnings: [] });
  });

  it("bot sem permissão no canal avisa com o que falta", () => {
    const res = checkSettingValue(def("DISCORD_EVENTS_CHANNEL_ID"), { kind: "text_channel", botCanView: true, botCanSend: false, everyoneCanView: false });
    expect(res.ok && res.warnings[0]).toContain("Enviar mensagens");
  });

  it("sem conferência no Discord grava com aviso; região não depende do Discord", () => {
    expect(checkSettingValue(def("DISCORD_TIMELINE_CHANNEL_ID"), undefined)).toMatchObject({ ok: true });
    expect(checkSettingValue(def("ALBION_REGION"), undefined)).toEqual({ ok: true, warnings: [] });
  });
});
