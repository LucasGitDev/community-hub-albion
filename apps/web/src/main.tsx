import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { canOpenEventCentral, canSeeWithdrawalQueue } from "@albion-hub/shared";
import { createBrowserRouter, createRoutesFromElements, Navigate, Route, RouterProvider } from "react-router";
import { Toaster } from "sonner";
import "@fontsource-variable/geist";
import "./index.css";
import { AuthProvider } from "./auth/AuthProvider";
import { RequireAbility, RequireAnyWalletReader, RequireAuth, RequirePermission } from "./auth/guards";
import { AppShell } from "./components/AppShell";
import { AdminBlacklist } from "./pages/AdminBlacklist";
import { AdminMembers } from "./pages/AdminMembers";
import { AdminAccess } from "./pages/AdminAccess";
import { AdminSettings } from "./pages/AdminSettings";
import { Events } from "./pages/Events";
import { EventPage } from "./pages/EventPage";
import { WalletProvider } from "./api/WalletProvider";
import { QueueProvider } from "./api/QueueProvider";
import { ShopQueueProvider } from "./api/ShopQueueProvider";
import { Login } from "./pages/Login";
import { MyWithdrawals } from "./pages/MyWithdrawals";
import { Novidades } from "./pages/Novidades";
import { Profile } from "./pages/Profile";
import { Shop } from "./pages/Shop";
import { StaffLootSplits } from "./pages/StaffLootSplits";
import { StaffMembers } from "./pages/StaffMembers";
import { StaffEvents } from "./pages/StaffEvents";
import { StaffGuildLedger } from "./pages/StaffGuildLedger";
import { StaffRoles } from "./pages/StaffRoles";
import { StaffTemplates } from "./pages/StaffTemplates";
import { StaffShopOrders } from "./pages/StaffShopOrders";
import { StaffWithdrawals } from "./pages/StaffWithdrawals";
import { Wallet } from "./pages/Wallet";
import { ThemeProvider, useTheme } from "./theme/theme";

/**
 * Roteador de dados (e não `BrowserRouter`): a tela Acessos bloqueia a saída com mudança pendente, e
 * `useBlocker` só existe aqui (TASK-052.03, AC3). As rotas seguem como JSX, só mudou quem as monta.
 */
const router = createBrowserRouter(
  createRoutesFromElements(
    <>
          <Route path="/entrar" element={<Login />} />
          <Route
            element={
              <RequireAuth>
                <WalletProvider>
                  {/* QueueProvider: fila de saques da staff (TASK-032); não busca nada sem a permissão. */}
                  <QueueProvider>
                    {/* ShopQueueProvider: fila de pedidos da loja (TASK-060); sem `shop:fulfill` não busca nada. */}
                    <ShopQueueProvider>
                      <AppShell />
                    </ShopQueueProvider>
                  </QueueProvider>
                </WalletProvider>
              </RequireAuth>
            }
          >
            <Route path="/carteira" element={<Wallet />} />
            <Route path="/saques" element={<MyWithdrawals />} />
            <Route path="/perfil" element={<Profile />} />
            {/* Novidades (TASK-101): versões do CHANGELOG, para qualquer membro logado. */}
            <Route path="/novidades" element={<Novidades />} />
            {/* TASK-041: "Meu nick" virou "Meu perfil"; link antigo (e o do bot) continua funcionando. */}
            <Route path="/nick" element={<Navigate to="/perfil" replace />} />
            {/* Loja: qualquer membro vê o catálogo e compra com Buffunfa (TASK-059). */}
            <Route path="/loja" element={<Shop />} />
            {/* Eventos: qualquer membro vê e se inscreve (TASK-023). */}
            <Route path="/eventos" element={<Events />} />
            {/* Página própria do evento (TASK-110): o endereço que a mensagem do Discord e a lista apontam. */}
            <Route path="/eventos/:id" element={<EventPage />} />
            {/* Gate de UI com as mesmas regras CASL da API; a API é a autoridade (TASK-009). */}
            {/* Quem aprova, recusa ou paga vê a fila (AC7, TASK-052.03); cada botão confere a própria ação. */}
            <Route
              path="/staff/saques"
              element={
                <RequireAbility check={canSeeWithdrawalQueue}>
                  <StaffWithdrawals />
                </RequireAbility>
              }
            />
            {/* Fila de pedidos da loja (TASK-060): `shop:fulfill`, hoje no bloco staff (F6-25). */}
            <Route
              path="/staff/pedidos"
              element={
                <RequirePermission action="fulfill" subject="ShopOrder">
                  <StaffShopOrders />
                </RequirePermission>
              }
            />
            {/* Extrato da guilda (TASK-099): quem lê qualquer carteira. `read Wallet` sozinho deixaria o membro entrar. */}
            <Route
              path="/staff/extrato"
              element={
                <RequireAnyWalletReader>
                  <StaffGuildLedger />
                </RequireAnyWalletReader>
              }
            />
            {/* Quem cria, ou divide o evento de qualquer pessoa, chega à Central (AC7): o botão de criar confere `create`. */}
            <Route
              path="/staff/eventos"
              element={
                <RequireAbility check={canOpenEventCentral}>
                  <StaffEvents />
                </RequireAbility>
              }
            />
            <Route
              path="/staff/templates"
              element={
                <RequirePermission action="update" subject="EventTemplate">
                  <StaffTemplates />
                </RequirePermission>
              }
            />
            {/* Catálogo de roles (TASK-040): mesma permissão que tinha dentro de /staff/templates. */}
            <Route
              path="/staff/roles"
              element={
                <RequirePermission action="update" subject="EventTemplate">
                  <StaffRoles />
                </RequirePermission>
              }
            />
            <Route
              path="/staff/membros"
              element={
                <RequirePermission action="approve" subject="MemberRequest">
                  <StaffMembers />
                </RequirePermission>
              }
            />
            {/* Página de levas (TASK-103): `read LootSplit` é o que a API exige. Caller vê só os próprios eventos; membro não tem. */}
            <Route
              path="/staff/splits"
              element={
                <RequirePermission action="read" subject="LootSplit">
                  <StaffLootSplits />
                </RequirePermission>
              }
            />
            <Route
              path="/admin/membros"
              element={
                /* `read`/`MemberProfile` (TASK-047): admin e staff gerem a ficha do membro aqui. Não é
                   `read`/`UserRole` — esse subject é só de papéis, e `/admin/papeis` segue exclusivo do
                   admin logo abaixo. Member e caller continuam fora. */
                <RequirePermission action="read" subject="MemberProfile">
                  <AdminMembers />
                </RequirePermission>
              }
            />
            {/* Blacklist de pessoas (TASK-114.02, BL8): `read` em `Blacklist` é o que a API exige (`manage` concede). */}
            <Route
              path="/admin/blacklist"
              element={
                <RequirePermission action="read" subject="Blacklist">
                  <AdminBlacklist />
                </RequirePermission>
              }
            />
            {/* Configurações de funcionamento (TASK-122): `read` em `Settings` só o admin tem. */}
            <Route
              path="/admin/configuracoes"
              element={
                <RequirePermission action="read" subject="Settings">
                  <AdminSettings />
                </RequirePermission>
              }
            />
            {/* Acessos (TASK-052.03) troca Papéis: o endereço antigo leva para a tela nova, que confere a mesma permissão. */}
            <Route
              path="/admin/acessos"
              element={
                <RequirePermission action="read" subject="UserRole">
                  <AdminAccess />
                </RequirePermission>
              }
            />
            <Route path="/admin/papeis" element={<Navigate to="/admin/acessos" replace />} />
          </Route>
          <Route path="*" element={<Navigate to="/carteira" replace />} />
    </>,
  ),
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
    <AuthProvider>
      <RouterProvider router={router} />
      <ThemedToaster />
    </AuthProvider>
    </ThemeProvider>
  </StrictMode>,
);

/** Toaster segue o tema do painel. */
function ThemedToaster() {
  const { theme } = useTheme();
  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      mobileOffset={{ bottom: "calc(4.5rem + env(safe-area-inset-bottom))" }}
      toastOptions={{ className: "font-sans" }}
    />
  );
}
