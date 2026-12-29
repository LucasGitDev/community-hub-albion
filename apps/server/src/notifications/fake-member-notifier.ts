import type { MemberNotice, MemberNotifier } from "../domain/member-notice.js";

/** Dublê do aviso no privado: guarda o que foi pedido, para o teste afirmar o aviso certo, depois do commit. */
export class FakeMemberNotifier implements MemberNotifier {
  readonly notices: MemberNotice[] = [];

  notify(notice: MemberNotice): void {
    this.notices.push(notice);
  }
}
