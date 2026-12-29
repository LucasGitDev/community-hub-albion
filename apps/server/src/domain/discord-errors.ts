/** Código de "a configuração não está escolhida" (TASK-122): a mensagem já diz o que fazer, sem citar env. */
export const CONFIG_MISSING = "CONFIG_MISSING";

/** Erro para a função que precisa de uma configuração ainda não escolhida. Não derruba nada: quem chama registra. */
export function configMissingError(label: string): Error {
  return Object.assign(new Error(`${label} não está configurado. Um admin escolhe em Configurações.`), { code: CONFIG_MISSING });
}

/** Texto acionável (PT-BR) para erros do Discord que o operador consegue resolver. */
export function describeDiscordError(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (code === 50001) {
    return `Discord recusou acesso (${message}). Convide o bot na guild GUILD_ID com os escopos "bot" e "applications.commands".`;
  }
  if (code === 50013) {
    return `Bot sem permissão no Discord (${message}). Confira as permissões do bot (Gerenciar Apelidos/Cargos) e se o cargo do bot está acima do cargo alvo e do membro (o dono da guild nunca pode ter o apelido alterado por bots).`;
  }
  if (code === "GUILD_OWNER_NICKNAME") {
    return `${message}. Limitação do Discord: altere o apelido do dono manualmente.`;
  }
  if (code === 10007) {
    return `Membro não está na guild (${message}). Nada aplicado no Discord.`;
  }
  if (code === CONFIG_MISSING) return message;
  if (code === 10003 || code === "STAFF_CHANNEL_NOT_TEXT") {
    return `Canal da staff não encontrado ou não aceita mensagens (${message}). Escolha outro em Configurações e confira se o bot vê o canal (Ver canal, Enviar mensagens, Inserir links).`;
  }
  if (code === "EVENTS_CHANNEL_NOT_TEXT") {
    return `Canal de eventos não encontrado ou não aceita mensagens (${message}). Escolha outro em Configurações e confira se o bot vê o canal (Ver canal, Enviar mensagens, Inserir links).`;
  }
  if (code === "EVENT_CATEGORY_INVALID") {
    return `Categoria dos eventos não encontrada (${message}). Escolha outra em Configurações e confira se o bot vê a categoria (Gerenciar Canais para criar e apagar o canal do evento).`;
  }
  if (code === "WAITING_VOICE_CHANNEL_INVALID") {
    return `Canal "Aguardando Evento" não encontrado ou não é de voz (${message}). Escolha outro em Configurações e confira se o bot vê o canal (Ver canal, Conectar, Mover Membros).`;
  }
  if (code === "EVENT_VOICE_CHANNEL_INVALID") {
    return `Canal de voz do evento não encontrado ou não aceita a operação (${message}). Confira se ele ainda existe e se o bot tem Ver canal, Enviar mensagens e Gerenciar Canais nele.`;
  }
  if (code === 50007 || code === "DIRECT_MESSAGE_UNAVAILABLE") {
    // Esperado, não é falha de config: o Discord recusa DM de quem não é amigo (TASK-087, PE14).
    return `Pessoa com o privado fechado (${message}). O chamado cai para menção no chat da call.`;
  }
  if (code === 10008) {
    return `Mensagem do embed não existe mais (${message}).`;
  }
  return `Erro do cliente Discord: ${message}`;
}

/** Código do erro quando uma chamada ao Discord passa do prazo que o próprio serviço deu (TASK-113, ajuste 2). */
export const DISCORD_CALL_TIMEOUT = "DISCORD_CALL_TIMEOUT";

export function isDiscordCallTimeout(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === DISCORD_CALL_TIMEOUT;
}

/** Código 10007: a pessoa não está (mais) na guild. A remoção de cargos trata isso como "fora do servidor". */
export function isUnknownMember(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === 10007;
}

/**
 * Motivo curto, em português, de um cargo que não saiu. Vai para a tela de quem baniu e para a timeline, então
 * não cita variável de ambiente: o que a staff pode fazer é o que a frase diz.
 */
export function describeRoleRemovalError(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  if (code === 50013) return "O Discord recusou: o bot não tem permissão para tirar este cargo (confira Gerenciar Cargos e a posição do cargo do bot).";
  if (code === 10007) return "A pessoa saiu do servidor durante a remoção.";
  if (code === DISCORD_CALL_TIMEOUT) return "O Discord não respondeu a tempo. Tente de novo.";
  return "O Discord falhou ao tirar o cargo. Tente de novo.";
}

/**
 * Falha ao publicar a cópia do evento num canal escolhido pelo caller (TASK-062). Vai na resposta
 * efêmera e no log, então diz o que fazer no próprio canal em vez de apontar para uma env.
 */
export function describeEventCopyError(error: unknown, channelId: string): string {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  if (code === 10003 || code === "EVENT_COPY_CHANNEL_INVALID") {
    return `Não achei o canal <#${channelId}> neste servidor, ou ele não aceita mensagens. Escolha um canal de texto ou de anúncios.`;
  }
  if (code === 50001 || code === 50013) {
    return `O bot não tem permissão em <#${channelId}>. Nas permissões do canal, libere para o cargo do bot: Ver canal, Enviar mensagens e Inserir links.`;
  }
  return `Não consegui publicar em <#${channelId}>: ${error instanceof Error ? error.message : String(error)}`;
}
