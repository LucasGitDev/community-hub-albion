/** Porta do id de um canal ou cargo configurado em Configurações (TASK-122). Lida na hora do uso; `null` = não escolhido. */
export type ChannelPort = () => string | null;
