import type { AppSettingDefinition, AppSettingType } from "@albion-hub/shared";

/**
 * O que o Discord disse sobre um id escolhido (TASK-122, item 7). `null` do lado de quem chama = o id não existe
 * nesta guild; `undefined` = não deu para conferir agora (bot desligado, Discord fora ou prazo).
 */
export interface SettingItemInspection {
  /** `unseen`: o Discord negou o acesso (50001). O item pode existir, mas o bot não o vê; é aviso, não recusa. */
  kind: "text_channel" | "voice_channel" | "category" | "role" | "emoji" | "other" | "unseen";
  /** Só cargo: é o @everyone da guild. */
  everyone?: boolean;
  /** Só cargo: gerenciado por integração (bot, assinatura). Não se dá nem se tira à mão. */
  managed?: boolean;
  /** Só cargo: tem a permissão de Administrador, que cobriria a guild inteira. */
  administrator?: boolean;
  /** Só cargo: fica acima do cargo do bot, então o bot não consegue dá-lo nem tirá-lo. */
  aboveBot?: boolean;
  /** Só canal: o bot vê o canal. */
  botCanView?: boolean;
  /** Só canal de texto: o bot escreve nele. */
  botCanSend?: boolean;
  /** Só canal: o @everyone vê o canal. */
  everyoneCanView?: boolean;
}

export type SettingCheck = { ok: true; warnings: string[] } | { ok: false; error: string };

/** Configurações que mostram valores internos: visível para todos é aviso (TASK-122, item 7). O mural da blacklist fica de fora: quem vê o canal vê os nomes, e isso é o propósito dele. */
export const SENSITIVE_SETTING_KEYS: ReadonlySet<string> = new Set(["DISCORD_STAFF_CHANNEL_ID", "DISCORD_TIMELINE_CHANNEL_ID"]);

const TYPE_LABEL: Record<AppSettingType, string> = {
  text_channel: "um canal de texto ou de anúncios",
  voice_channel: "um canal de voz",
  category: "uma categoria",
  role: "um cargo",
  emoji: "um emoji deste servidor",
  region: "uma região",
};

/**
 * Confere o valor antes de gravar. Recusa o que quebraria a função (tipo errado, cargo que o bot não pode
 * manejar, item que não existe) e devolve aviso para o que ainda deixa a função de pé mas merece atenção.
 */
export function checkSettingValue(definition: AppSettingDefinition, inspection: SettingItemInspection | null | undefined): SettingCheck {
  const warnings: string[] = [];
  // Região não é item da guild: o formato já basta e não há o que conferir no Discord.
  if (definition.type === "region") return { ok: true, warnings };
  if (inspection === undefined) {
    return { ok: true, warnings: ["Não consegui conferir no Discord agora: o valor foi gravado sem conferência."] };
  }
  if (inspection === null) return { ok: false, error: `Não achei esse item neste servidor. Escolha ${TYPE_LABEL[definition.type]} da lista.` };
  if (inspection.kind === "unseen") {
    return { ok: true, warnings: ["O bot não consegue ver este item no Discord. Dê ao cargo do bot Ver canal nele (ou acesso ao item) e salve de novo; sem isso a função não o usa."] };
  }

  const expected = definition.type === "text_channel" ? "text_channel" : definition.type === "voice_channel" ? "voice_channel" : definition.type === "category" ? "category" : definition.type === "role" ? "role" : definition.type === "emoji" ? "emoji" : "other";
  if (inspection.kind !== expected) return { ok: false, error: `Esse item não é ${TYPE_LABEL[definition.type]}.` };

  if (inspection.kind === "role") {
    if (inspection.everyone) return { ok: false, error: "O cargo @everyone não pode ser o cargo Membro: todo mundo, até quem não é membro, o receberia." };
    if (inspection.managed) return { ok: false, error: "Este cargo é gerenciado por uma integração. Escolha outro cargo." };
    if (inspection.administrator) return { ok: false, error: "Este cargo tem permissão de Administrador: não dá para usá-lo como cargo Membro." };
    if (inspection.aboveBot) warnings.push("O cargo está acima do cargo do bot: o bot não consegue dá-lo nem tirá-lo. Suba o cargo do bot na hierarquia.");
  }

  if (inspection.kind === "text_channel" || inspection.kind === "voice_channel") {
    if (inspection.botCanView === false) warnings.push("O bot não vê este canal. Libere Ver canal para o cargo do bot.");
    if (inspection.kind === "text_channel" && inspection.botCanSend === false) warnings.push("O bot não escreve neste canal. Libere Enviar mensagens e Inserir links para o cargo do bot.");
    if (SENSITIVE_SETTING_KEYS.has(definition.key) && inspection.everyoneCanView) {
      warnings.push("Este canal está visível para todos. Ele mostra valores ou nomes: restrinja Ver canal ao admin e à staff.");
    }
  }
  return { ok: true, warnings };
}
