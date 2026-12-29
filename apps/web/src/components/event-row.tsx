import { ATTENDANCE_MIN_PERCENT, attendancePrizeNotice, entryFeeLabel, formatAmount, NO_ENTRY_FEE, type EventDto } from "@albion-hub/shared";
import { ChevronRight, Coins, LogOut, Ticket } from "lucide-react";
import { Link } from "react-router";
import { Amount, Pill } from "@/components/display";
import { EntryFeePill, EventArchivedNote, EventCancelledNote, EventMeta, EventStatusPill, FillMeter } from "@/components/events";
import { Button } from "@/components/ui/button";
import { canJoinEvent, eventFill, eventPagePath, missingBuffunfaFor, mySignupFor, mySignupLabel, roleViews, type EventBoard, type RoleView } from "@/lib/events";
import { cn } from "@/lib/utils";

/**
 * Linha de um evento na lista do membro (TASK-023). A página do evento (TASK-110) reusa os botões de role,
 * a dica de Buffunfa e o guia de roles daqui, para que a regra de "quanto falta" e de "espera" não mude de tela.
 */
export function EventRow({
  event,
  board,
  busy,
  buffunfa,
  onJoin,
  onLeave,
}: {
  event: EventDto;
  board: EventBoard;
  busy: string | null;
  /** Saldo em Buffunfa; null enquanto a carteira não respondeu (aí nada é bloqueado por suposição). */
  buffunfa: bigint | null;
  onJoin: (event: EventDto, role: RoleView) => void;
  onLeave: (event: EventDto) => void;
}) {
  const signup = mySignupFor(event.id, board.mySignups);
  const roles = roleViews(event, board.occupancy, signup);
  const fill = eventFill(roles);
  const label = mySignupLabel(signup);
  const open = canJoinEvent(event);
  const entryFee = BigInt(event.entryFee);
  // Quem já está inscrito **já pagou**: o aviso de saldo é só para quem ainda vai entrar. E enquanto
  // a carteira não respondeu (`null`) nada é travado: a API é a autoridade e recusa com o número certo.
  const missing = missingBuffunfaFor(event, signup, buffunfa);
  // Cancelado não promete prêmio nenhum (mesma regra do embed). Nos outros estados o prêmio aparece, inclusive antes da inscrição.
  const showPrize = event.status !== "cancelled";
  const paysPrize = showPrize && roles.some((r) => r.buffunfaValue > NO_ENTRY_FEE);

  return (
    <li className="px-4 py-(--row-py)">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-medium">
              <Link to={eventPagePath(event.id)} className="rounded-sm underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
                {event.name}
              </Link>
            </p>
            <EventStatusPill status={event.status} />
            <EntryFeePill entryFee={entryFee} />
            {label && (
              <Pill tone="info" icon={<Ticket aria-hidden />}>
                {label}
              </Pill>
            )}
          </div>
          <EventMeta event={event} className="mt-0.5" />
          {event.description && <p className="mt-1 text-sm text-muted-foreground">{event.description}</p>}
          <EventCancelledNote event={event} className="mt-2" />
          <EventArchivedNote event={event} className="mt-2" />
        </div>
        <div className="w-full sm:w-52">
          <FillMeter {...fill} />
        </div>
      </div>

      {/* Falta Buffunfa: diz **quanto** falta, e não só que faltou — é o número que dá o próximo passo
          (revenue-centric-design: números em vez de adjetivos). Os botões de role saem de cena junto,
          para ninguém clicar num 409 que já é conhecido aqui. */}
      {missing !== null && <MissingBuffunfa missing={missing} buffunfa={buffunfa} />}

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {/* Inscrição fechada não vira fileira de botões desligados: vira placar, que é o que ainda informa. */}
        {open
          ? roles.map((role) => (
              <RoleButton
                key={role.slotId}
                role={role}
                busy={busy === `${event.id}:${role.slotId}`}
                entryFee={signup ? NO_ENTRY_FEE : entryFee}
                prize={showPrize ? role.buffunfaValue : NO_ENTRY_FEE}
                blocked={missing !== null ? entryFeeLabel(entryFee) : null}
                onClick={() => onJoin(event, role)}
              />
            ))
          : roles.map((role) => <RoleScore key={role.slotId} role={role} prize={showPrize ? role.buffunfaValue : NO_ENTRY_FEE} />)}
        {signup && open && (
          <Button variant="ghost" size="sm" disabled={busy === `${event.id}:leave`} onClick={() => onLeave(event)}>
            <LogOut />
            Sair do evento
          </Button>
        )}
      </div>

      {/* Condição uma vez por evento, não em cada role: o número de presença é o mesmo para todas. */}
      {paysPrize && <p className="mt-2 text-xs text-muted-foreground">{attendancePrizeNotice()}</p>}

      <RoleGuide roles={roles} />
    </li>
  );
}

/** Aviso de saldo curto: diz quanto falta e quanto a pessoa tem. Usado pela lista e pela página do evento. */
export function MissingBuffunfa({ missing, buffunfa }: { missing: bigint; buffunfa: bigint | null }) {
  return (
    <p role="status" className="mt-3 flex items-start gap-2 rounded-lg border border-brand/35 bg-brand/10 px-3 py-2 text-sm">
      <Coins className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
      <span className="min-w-0">
        Faltam <Amount value={missing} currency="buffunfa" className="font-semibold" /> para a entrada deste evento.
        <span className="text-muted-foreground"> Você tem <Amount value={buffunfa ?? NO_ENTRY_FEE} currency="buffunfa" />.</span>
      </span>
    </p>
  );
}

/** Placar de uma role com as inscrições fechadas: não é botão, mas continua dizendo vagas e prêmio. */
export function RoleScore({ role, prize }: { role: RoleView; prize: bigint }) {
  return (
    <span className={cn("flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm text-muted-foreground", role.mine && "border-foreground/40 text-foreground")}>
      {role.name}
      {prize > NO_ENTRY_FEE && <span className="num text-xs font-semibold">· prêmio {formatAmount(prize, "buffunfa")}</span>}
      <span className="num">
        {role.confirmed}/{role.slots}
      </span>
    </span>
  );
}

/**
 * Botão de role: mostra ocupação, destaca a minha e avisa antes do clique quando a role está lotada
 * ("entrar na espera"), pra ninguém clicar achando que garantiu vaga.
 */
/**
 * O botão diz o que o clique faz: num evento cobrado, o custo entra no nome acessível da vaga, e não
 * só no selo ao lado. Quem já está inscrito não vê o custo de novo — ele já pagou, e trocar de role
 * não cobra. O selo continua sendo a leitura de relance; isto é a promessa no próprio controle.
 */
export function RoleButton({
  role,
  busy,
  entryFee,
  prize,
  blocked,
  onClick,
}: {
  role: RoleView;
  busy: boolean;
  entryFee: bigint;
  /** Prêmio mostrado no botão (zero = não paga, ou evento cancelado). */
  prize: bigint;
  blocked: string | null;
  onClick: () => void;
}) {
  const mineLabel = role.mine === "confirmed" ? "sua role" : role.mine === "waitlist" ? `espera ${role.myPosition}º` : null;
  return (
    <Button
      variant={role.mine ? "default" : "outline"}
      size="sm"
      title={blocked ?? undefined}
      disabled={busy || role.mine === "confirmed" || blocked !== null}
      onClick={onClick}
      aria-label={`${role.name}, ${role.confirmed} de ${role.slots} vagas${role.full ? ", lotada" : ""}${
        entryFee > NO_ENTRY_FEE ? `. Custa ${formatAmount(entryFee, "buffunfa")} para entrar` : ""
      }${prize > NO_ENTRY_FEE ? `. Prêmio de ${formatAmount(prize, "buffunfa")} com ${ATTENDANCE_MIN_PERCENT}% de presença na call` : ""}${
        role.description ? `. ${role.description}` : ""
      }`}
      className={cn("h-11 gap-1.5 sm:h-8", role.full && !role.mine && "border-dashed text-muted-foreground")}
    >
      <span className="truncate">{role.name}</span>
      {prize > NO_ENTRY_FEE && <span className="num text-xs font-semibold">· prêmio {formatAmount(prize, "buffunfa")}</span>}
      <span className="num tabular-nums">
        {role.confirmed}/{role.slots}
      </span>
      {mineLabel && <span className="text-xs opacity-80">· {mineLabel}</span>}
      {!role.mine && role.full && <span className="text-xs">· espera</span>}
    </Button>
  );
}

/**
 * O que se espera de cada role (TASK-039), no lugar onde a decisão acontece: logo abaixo dos botões
 * de inscrição. Fica fechado porque quem já sabe a role só quer clicar; `details` abre no toque e no
 * teclado, então funciona no celular — que é onde a galera se inscreve — sem depender de hover.
 */
export function RoleGuide({ roles, summaryClassName }: { roles: readonly RoleView[]; summaryClassName?: string }) {
  const described = roles.filter((r) => r.description);
  if (described.length === 0) return null;
  return (
    <details className="group mt-2">
      <summary className={cn("inline-flex w-fit cursor-pointer list-none items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none", summaryClassName)}>
        <ChevronRight className="size-3.5 transition-transform duration-150 ease-out group-open:rotate-90" aria-hidden />
        O que cada role faz
      </summary>
      <dl className="mt-1.5 grid gap-1 border-l pl-3 text-xs sm:grid-cols-2">
        {described.map((role) => (
          <div key={role.slotId} className="flex gap-1.5">
            <dt className="shrink-0 font-medium">{role.name}</dt>
            <dd className="min-w-0 text-muted-foreground">{role.description}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
