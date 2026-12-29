import { accessSummary, canOpenEventCentral, canReadGuildLedger, canSeeWithdrawalQueue, ROLE_LABELS, type Action, type SubjectType } from "@albion-hub/shared";
import { NavLink, Outlet, useLocation } from "react-router";
import { CalendarPlus, CalendarRange, Coins, LayoutTemplate, HandCoins, CircleUser, KeyRound, LogOut, Newspaper, PackageCheck, ReceiptText, ScrollText, Settings, Shield, ShieldBan, Store, Swords, Users, UsersRound, Vault } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth, useCurrentUser } from "@/auth/AuthProvider";
import { Amount } from "@/components/display";
import { useWallet } from "@/api/WalletProvider";
import { useShopOrderQueue } from "@/api/ShopQueueProvider";
import { useWithdrawalQueue } from "@/api/QueueProvider";
import { ThemeToggle } from "@/theme/theme";
import { AppVersionLabel } from "@/components/AppVersionLabel";
import { seesManagement, useNovidadesDot } from "@/lib/novidades";

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  /** Item só aparece se o papel permitir (mesmas regras CASL da API). */
  can?: [Action, SubjectType];
  /** Contador ao lado do item (ex.: fila pendente). */
  count?: number;
  /** Rótulo da barra do celular, onde seis itens dividem 390 px. Sem ele, vale `label`. */
  shortLabel?: string;
  /** Ponto discreto de "tem novidade" (TASK-101). Não é contador: não mostra número. */
  dot?: boolean;
  /** Regra que não cabe em `can` (ex.: qualquer carteira, não só a própria). Vence `can` quando existe. */
  visible?: boolean;
}

export function AppShell() {
  const { user, ability } = useCurrentUser();
  const { logout } = useAuth();
  // Saldo e meus saques (TASK-031) e a fila da staff (TASK-032) vêm da API real, do mesmo provider que
  // as telas leem: o contador do menu nunca diverge do número que a fila mostra.
  const { balance, balances, withdrawals } = useWallet();
  const { items: queueItems } = useWithdrawalQueue();
  const { orders: shopQueue } = useShopOrderQueue();
  const { pathname } = useLocation();
  const allowed = (item: NavItem) => (item.visible !== undefined ? item.visible : !item.can || ability.can(item.can[0], item.can[1]));

  const myOpen = withdrawals.filter((w) => w.status === "pending" || w.status === "approved").length;
  const queue = queueItems.filter((w) => w.status === "pending").length;
  // O contador da loja conta o que ainda ninguém pegou: pedido já `claimed` tem dono e não é trabalho novo.
  const shopOpen = shopQueue.filter((o) => o.status === "reserved").length;

  const novidadesDot = useNovidadesDot(seesManagement(user));

  const personal: NavItem[] = [
    { to: "/carteira", label: "Carteira", icon: <Coins /> },
    { to: "/eventos", label: "Eventos", icon: <CalendarRange /> },
    { to: "/loja", label: "Loja", icon: <Store /> },
    { to: "/saques", label: "Meus saques", shortLabel: "Saques", icon: <HandCoins />, count: myOpen },
    { to: "/perfil", label: "Meu perfil", shortLabel: "Perfil", icon: <CircleUser /> },
    // TASK-101: versão nova desde a última aberta. Abrir a página apaga o ponto.
    { to: "/novidades", label: "Novidades", icon: <Newspaper />, dot: novidadesDot },
  ];
  const management = (
    [
      // Quem aprova, recusa ou paga vê a fila (AC7): o menu não exige só aprovar.
      { to: "/staff/saques", label: "Fila de saques", icon: <Vault />, visible: canSeeWithdrawalQueue(ability), count: queue },
      { to: "/staff/pedidos", label: "Fila de pedidos", icon: <PackageCheck />, can: ["fulfill", "ShopOrder"], count: shopOpen },
      // Quem cria evento, ou divide o de qualquer pessoa (AC7): sem criar, a Central mostra a lista sem o botão.
      { to: "/staff/eventos", label: "Central de eventos", icon: <CalendarPlus />, visible: canOpenEventCentral(ability) },
      // TASK-099: o extrato da guilda, por `wallets:view` (`read Wallet` o membro também tem, para a própria).
      { to: "/staff/extrato", label: "Extrato da guilda", icon: <ReceiptText />, visible: canReadGuildLedger(ability) },
      { to: "/staff/templates", label: "Templates", icon: <LayoutTemplate />, can: ["update", "EventTemplate"] },
      { to: "/staff/roles", label: "Roles", icon: <Shield />, can: ["update", "EventTemplate"] },
      { to: "/staff/membros", label: "Membros", icon: <Users />, can: ["approve", "MemberRequest"] },
      // TASK-103: quem lê as levas (staff, admin e caller, que vê só os próprios eventos). Membro não vê.
      { to: "/staff/splits", label: "Loot splits", icon: <ScrollText />, can: ["read", "LootSplit"] },
      // `read`/`MemberProfile` (TASK-047): admin e staff gerem a ficha do membro. `UserRole` é só papéis.
      { to: "/admin/membros", label: "Membros do painel", icon: <UsersRound />, can: ["read", "MemberProfile"] },
      // TASK-114.02: a mesma regra da API. `manage` em Blacklist (capacidade blacklist:manage) concede `read`.
      { to: "/admin/blacklist", label: "Blacklist", icon: <ShieldBan />, can: ["read", "Blacklist"] },
      // TASK-052.03: Acessos troca Papéis. Só admin lê `UserRole`, então só admin vê o item.
      { to: "/admin/acessos", label: "Acessos", icon: <KeyRound />, can: ["read", "UserRole"] },
      // TASK-122: canais, cargos e região. Só admin (`read` em `Settings`, que nenhuma capacidade concede).
      { to: "/admin/configuracoes", label: "Configurações", icon: <Settings />, can: ["read", "Settings"] },
    ] satisfies NavItem[]
  ).filter(allowed);
  const current = [...personal, ...management].find((i) => pathname.startsWith(i.to));
  const section = management.some((i) => i === current) ? "Gestão" : "Pessoal";
  // Papel é marca; o que a pessoa pode de fato sai do conjunto gravado (AC9): "Staff, ajustado" quando tirou uma caixa.
  const access = accessSummary({ roles: user.roles, capabilities: user.capabilities });
  const roleLabel = access.kind === "admin" ? ROLE_LABELS.admin : access.kind === "basic" ? ROLE_LABELS.member : access.label;
  const onLogout = () => {
    logout().catch(() => toast.error("Não foi possível sair. Tente de novo."));
  };

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <aside className="hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:flex md:h-dvh md:flex-col">
        <Brand className="h-14 border-b border-sidebar-border px-4" />
        <nav className="flex-1 overflow-y-auto px-2 py-3" aria-label="Principal">
          <NavGroup title="Pessoal" items={personal} />
          {management.length > 0 && <NavGroup title="Gestão" items={management} className="mt-5" />}
        </nav>
        <div className="flex items-center gap-3 border-t border-sidebar-border p-3">
          <Initials value={user.initials} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{user.nick}</p>
            <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
          </div>
          <button onClick={onLogout} className="press rounded-md p-2 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" aria-label="Sair">
            <LogOut className="size-4" />
          </button>
        </div>
        {/* TASK-100: versão no ar, rodapé da barra lateral (desktop). Some sozinho sem dado. */}
        <AppVersionLabel className="px-3 pb-3" />
      </aside>

      <div className="flex min-w-0 flex-col">
        {/* Barra de contexto: onde estou + saldo sempre à vista (âncora da carteira em qualquer tela). */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur-md md:px-6">
          <Brand className="md:hidden" />
          <p className="hidden min-w-0 items-center gap-2 text-sm md:flex">
            <span className="text-muted-foreground">{section}</span>
            <span className="text-muted-foreground">/</span>
            <span className="truncate font-medium">{current?.label ?? "Painel"}</span>
          </p>
          <div className="flex items-center gap-2">
            {/*
              As duas moedas no chip (F6-26): Buffunfa só visível dentro da loja seria invisível até o
              membro já ter decidido comprar — ver o número subir é o que faz voltar ao evento. Ela vem
              primeiro e no ouro do `--brand`; a prata fica neutra, atrás do divisor. Nunca somadas (F6-27).
            */}
            <NavLink
              to="/carteira"
              className="press flex h-8 items-center gap-2 rounded-full border bg-card px-3 text-sm hover:bg-accent"
              aria-label="Meus saldos"
            >
              {/* A moeda da Buffunfa entrou no `<Amount>` (TASK-071) e o `<Sparkles>` que marcava a
                  Buffunfa aqui saiu junto: eram dois símbolos para a mesma coisa, e em 400px os 24px
                  dele eram a diferença entre o header caber e a página rolar de lado (F6-30). */}
              {balances ? (
                <Amount value={balances.buffunfa} currency="buffunfa" className="font-semibold" />
              ) : (
                <span className="h-3 w-10 animate-pulse rounded bg-muted" aria-hidden />
              )}
              <span className="h-4 w-px bg-border" aria-hidden />
              <Coins className="size-4 text-muted-foreground" aria-hidden />
              {balance ? (
                // Prata abreviada no chip: em 400px as duas moedas cheias não cabem, e o número exato
                // está a um clique na Carteira. Buffunfa continua cheia, que é a regra (F6-5).
                <Amount currency="silver" value={balance.available} short className="text-muted-foreground" />
              ) : (
                <span className="h-3 w-12 animate-pulse rounded bg-muted" aria-hidden />
              )}
            </NavLink>
            <ThemeToggle />
            <button onClick={onLogout} className="press rounded-md p-2 text-muted-foreground hover:bg-accent md:hidden" aria-label="Sair">
              <LogOut className="size-4" />
            </button>
          </div>
        </header>

        {/* mobile: toda área de gestão acessível (barra inferior só cabe os itens pessoais) */}
        {management.length > 0 && (
          <nav aria-label="Gestão" className="flex gap-2 overflow-x-auto border-b px-4 py-2 [scrollbar-width:none] md:hidden">
            {management.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    "press flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium [&_svg]:size-3.5",
                    isActive ? "border-foreground bg-foreground text-background" : "text-muted-foreground",
                  )
                }
              >
                {item.icon}
                {item.label}
                {!!item.count && <span className="num">{item.count}</span>}
              </NavLink>
            ))}
          </nav>
        )}

        <main className="w-full max-w-7xl flex-1 px-4 pt-5 pb-28 md:px-6 md:pt-6 md:pb-12">
          <Outlet />
        </main>
      </div>

      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-20 flex border-t bg-background/90 backdrop-blur-md md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {personal.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            aria-label={item.shortLabel ? [item.label, item.count || null].filter(Boolean).join(", ") : undefined}
            className={({ isActive }) =>
              cn(
                "relative flex min-w-0 flex-1 flex-col items-center gap-1 py-2.5 text-[0.6875rem] [&_svg]:size-5",
                isActive ? "font-medium text-foreground" : "text-muted-foreground",
              )
            }
          >
            {item.icon}
            {item.shortLabel ?? item.label}
            {!!item.count && (
              <span className="num absolute top-1.5 left-1/2 ml-2 grid h-4 min-w-4 place-items-center rounded-full bg-foreground px-1 text-[0.625rem] leading-none font-semibold text-background">
                {item.count}
              </span>
            )}
            {item.dot && <NewDot className="absolute top-2 left-1/2 ml-3" />}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function Brand({ className }: { className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground text-background">
        <Swords className="size-4" aria-hidden />
      </span>
      {/* Abaixo de 640px fica só o brasão: com o ícone da Buffunfa no chip (TASK-071), o nome inteiro
          não cabe na barra de 400px, e "Toca da Tur…" cortado seria pior do que só a marca. O nome
          continua na aba, no login e na barra lateral do desktop. `truncate` é a rede de segurança:
          a barra pode apertar, mas nunca empurra o saldo, que é a âncora dela (F6-26/F6-30). */}
      <span className="hidden truncate text-lg font-semibold tracking-tight sm:inline">Toca da Turma</span>
    </div>
  );
}

function NavGroup({ title, items, className }: { title: string; items: NavItem[]; className?: string }) {
  return (
    <div className={className}>
      <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li key={item.to}>
            <NavLink
              to={item.to}
              className={({ isActive }) =>
                cn(
                  "flex h-9 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-150 [&_svg]:size-4",
                  isActive
                    ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                )
              }
            >
              {item.icon}
              <span className="flex-1">{item.label}</span>
              {!!item.count && (
                <span className="num grid h-5 min-w-5 place-items-center rounded-full bg-muted px-1.5 text-xs font-semibold text-foreground">
                  {item.count}
                </span>
              )}
              {item.dot && <NewDot />}
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ponto de novidade: discreto, com texto só para leitor de tela (TASK-101). */
function NewDot({ className }: { className?: string }) {
  return (
    <>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full bg-info", className)} data-testid="novidades-dot" />
      <span className="sr-only">versão nova</span>
    </>
  );
}

function Initials({ value }: { value: string }) {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground" aria-hidden>
      {value}
    </span>
  );
}
