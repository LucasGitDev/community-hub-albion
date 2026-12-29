import { formatAmount, NO_ENTRY_FEE, type EventDto } from "@albion-hub/shared";
import { useState } from "react";
import { toast } from "sonner";
import type { RoleView } from "@/lib/events";
import * as api from "@/api/events";
import { errorText } from "@/api/http";
import { useWallet } from "@/api/WalletProvider";

/**
 * Entrar, trocar de role e sair do evento (TASK-023 / TASK-110). Mesmo rito para a lista e para a página:
 * trava o botão, avisa no toast, recarrega a tela e atualiza a carteira quando o evento cobra. Os textos e as
 * confirmações são os mesmos nos dois lugares, por isso moram aqui.
 */
export function useEventActions(refresh: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const wallet = useWallet();

  async function act<T>(key: string, run: () => Promise<T>, ok: (result: T) => { title: string; description?: string }) {
    setBusy(key);
    try {
      const result = await run();
      const message = ok(result);
      toast.success(message.title, { description: message.description });
      refresh();
    } catch (e) {
      toast.error(errorText(e, "Não foi possível falar com o servidor."));
      refresh();
    } finally {
      setBusy(null);
    }
  }

  /** Toda inscrição e saída mexe na carteira quando o evento cobra: o chip do header recarrega junto. */
  const feeOf = (event: EventDto) => BigInt(event.entryFee);
  const charged = (event: EventDto) => (feeOf(event) > NO_ENTRY_FEE ? `Taxa de entrada: ${formatAmount(feeOf(event), "buffunfa")}.` : "");

  const join = (event: EventDto, role: RoleView) =>
    void act(`${event.id}:${role.slotId}`, () => api.joinEvent(event.id, role.slotId), (signup) => {
      if (feeOf(event) > NO_ENTRY_FEE) wallet.refresh();
      return signup.status === "confirmed"
        ? { title: `Vaga garantida em ${role.name}`, description: [event.name, charged(event)].filter(Boolean).join(" · ") }
        : {
            title: `Você entrou na espera de ${role.name}`,
            description: `Posição ${signup.position}. Se abrir vaga, você sobe sozinho. ${charged(event)}`.trim(),
          };
    });

  const leave = (event: EventDto) =>
    void act(`${event.id}:leave`, () => api.leaveEvent(event.id), () => {
      if (feeOf(event) > NO_ENTRY_FEE) wallet.refresh();
      return {
        title: "Você saiu do evento",
        description: feeOf(event) > NO_ENTRY_FEE ? `${event.name} · ${formatAmount(feeOf(event), "buffunfa")} devolvidos na sua carteira.` : event.name,
      };
    });

  return { busy, join, leave };
}
