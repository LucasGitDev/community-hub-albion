import "reflect-metadata";
import type { Provider } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { MEMBER_NOTIFIER } from "../domain/member-notice.js";
import { FakeMemberNotifier } from "./fake-member-notifier.js";
import { MemberNotifierModule, NoopMemberNotifier } from "./member-notifier.module.js";
import { MemberNotifierService } from "./member-notifier.service.js";

/** Fiação do `MEMBER_NOTIFIER` (TASK-109): sem bot é no-op, com dublê é o dublê, com bot é o serviço do Discord. */
function notifierProvider(providers: Provider[]): Provider {
  const found = providers.find((p) => typeof p === "object" && p !== null && "provide" in p && p.provide === MEMBER_NOTIFIER);
  if (!found) throw new Error("MEMBER_NOTIFIER não registrado");
  return found;
}

describe("fiação do aviso no privado (TASK-109)", () => {
  it("sem bot, o aviso é no-op e a operação segue", () => {
    const provider = notifierProvider(MemberNotifierModule.register({ bot: false, publicUrl: null }).providers ?? []) as { useValue: unknown };
    expect(provider.useValue).toBeInstanceOf(NoopMemberNotifier);
  });

  it("com dublê, usa o dublê mesmo com bot", () => {
    const fake = new FakeMemberNotifier();
    const provider = notifierProvider(MemberNotifierModule.register({ bot: true, publicUrl: null, notifier: fake }).providers ?? []) as { useValue: unknown };
    expect(provider.useValue).toBe(fake);
  });

  it("com bot, usa o serviço que envia pelo Discord", () => {
    const providers = MemberNotifierModule.register({ bot: true, publicUrl: "https://painel.exemplo" }).providers ?? [];
    expect(providers).toContain(MemberNotifierService);
    expect(notifierProvider(providers)).toEqual({ provide: MEMBER_NOTIFIER, useExisting: MemberNotifierService });
  });
});
