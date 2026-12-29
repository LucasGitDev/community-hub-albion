/**
 * Comandos que a staff digita no chat do jogo, com o nick do inscrito (TASK-119, NJ4). Cada comando é uma
 * linha no catálogo: para acrescentar outro, basta um item novo, sem mexer na tela. Por ora só `/invite`.
 */
export const GAME_COMMANDS = [{ id: "invite", label: "/invite", build: (nick: string) => `/invite ${nick}` }] as const;

export type GameCommandId = (typeof GAME_COMMANDS)[number]["id"];

/**
 * Texto exato para colar no jogo: o nick sai com as bordas aparadas, sem espaço ou quebra no fim. O nick
 * que chega aqui é o aprovado (`gameNick`), e a grafia dele é a do jogo.
 */
export function buildGameCommand(id: GameCommandId, nick: string): string {
  const model = GAME_COMMANDS.find((command) => command.id === id);
  if (!model) throw new Error(`Comando do jogo desconhecido: ${id}`);
  return model.build(nick.trim());
}
