// Horário de Brasília sempre (TASK-094): o fuso do navegador não pode deslocar o horário do evento.
const dateTimeFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso)).replace(".", "");

const relFmt = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });

/** "há 3 horas" / "há 2 dias" desde um instante ISO. Usado na fila de pedidos e na seção de não aplicado (TASK-106). */
export function waitingFor(iso: string): string {
  const hours = Math.round((Date.now() - new Date(iso).getTime()) / 3_600_000);
  return hours < 24 ? relFmt.format(-hours, "hour") : relFmt.format(-Math.round(hours / 24), "day");
}
