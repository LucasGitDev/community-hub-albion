# albion-hub

Sistema de comunidade Discord (Albion Online): bot + API + painel web.
Docs (produto, arquitetura, skills, roadmap) vivem no Backlog.md: `backlog doc list --plain`.
Skills/tools do agent: doc "Skills" no backlog — **ler antes de qualquer tarefa de UI, UX, produto ou review**.

## Stack
- Monorepo: pnpm workspaces + Turborepo
- `apps/server`: NestJS + Necord (bot + API no mesmo processo), serve `apps/web` build estático
- `apps/web`: Vite + React SPA + Tailwind + shadcn/ui
- `packages/db`: Postgres + Drizzle (schema, migrations)
- `packages/shared`: tipos, DTOs, schemas zod, regras CASL compartilhadas
- Deploy: imagem Docker única, multi-stage
- Realtime: fora da v1 (polling)

## Regras
- Status: **setup/planejamento**. Não implementar features sem plano aprovado.
- Commits: Conventional Commits, atômicos, **sem** `Co-Authored-By`.
- Parâmetro de funcionamento (canal, cargo, categoria, emoji, região) é **configuração no banco**, editada por admin em
  Configurações (TASK-122), não env. Env fica só para o que o processo precisa antes do banco (token, guild, banco, OAuth,
  PUBLIC_URL, porta, sessão). Canal de env antiga vira semente do primeiro boot (`app_settings`, só preenche linha ausente).
- Ledger é imutável: correção só via estorno. Nunca UPDATE/DELETE em lançamentos.
- Valores monetários: inteiros (sem float).
- Início de evento, distribuição, etc: um serviço interno; comando Discord / painel / botão embed só chamam o serviço.
- RBAC via CASL, separado de cargos Discord.

## Changelog e versão (TASK-101)
- PR que muda algo visível para o membro ou para a staff leva uma entrada em `CHANGELOG.md`, dentro de `## [Unreleased]`, em linguagem de quem usa (sem nome de task, tabela, rota ou lib).
- Não sobe versão no PR: a versão sobe só ao cortar release (`pnpm release patch|minor|major`), e a tag vai depois do merge (`pnpm release tag`). Detalhes em `RELEASING.md`.
- A página `/novidades` lê o `CHANGELOG.md` no build da web: a entrada precisa estar no arquivo para aparecer.

## Fluxo de git (toda task)
- **Exceção**: diff 100% dentro de `.backlog/` (task, doc, decisão, arquivamento) vai **direto na `main`**, sem branch, sem PR e sem CI — o gate ignora `.backlog/**` no push. Qualquer arquivo fora do backlog no mesmo commit derruba a exceção.
- Nunca commitar direto na `main`. Uma branch por task: `<type>/task-XXX-slug` (ex: `feat/task-026-ledger`).
- Tasks em paralelo: worktree **sempre** em `.claude/worktrees/task-XXX` (ignorado no git): `git worktree add .claude/worktrees/task-XXX -b <branch> origin/main`, depois `pnpm install` dentro dele.
- Push + PR via `gh pr create` (título Conventional, corpo com `TASK-XXX`, resumo do gate e evidências).
- **Task só está Done quando o PR foi merged na `main`** com o check `summary` do quality gate verde.
- Merge: `gh pr merge --rebase --delete-branch` (preserva commits atômicos).
- Após merge: `git switch main && git pull`, apagar branch local, `git worktree remove` + `git worktree prune`, `git fetch --prune`.

## Quality gate e DoD
Doc "Quality Gate e DoD" no backlog. Resumo:
- `pnpm quality` (tudo) ou `pnpm quality lint,typecheck,coverage` (loop rápido). Thresholds em `quality.config.json`.
- Testes de banco precisam de Postgres: `POSTGRES_PORT=55432 docker compose -p <task> -f docker-compose.dev.yml up -d --wait` e `export TEST_DATABASE_URL=postgres://albion:albion@localhost:55432/albion_hub` (sem isso são pulados e a cobertura cai). Docker é OrbStack: sempre `timeout` nos comandos docker. Cada run cria o banco `ahtest_<hex>` (globalSetup em `packages/db/src/test-database.ts`), derruba no fim e varre órfãos de run morto no próximo. O e2e faz o mesmo com o próprio banco pelo lançador `scripts/e2e.mjs` (`pnpm e2e` e o gate usam ele; `E2E_REUSE_SERVER=true` usa o banco apontado por você).
- CI (`.github/workflows/quality-gate.yml`) roda o mesmo script e comenta o resumo no PR.
- Máquina disputada (cliente do jogo aberto, `uptime` com load alto): `E2E_WORKERS=2` no comando do gate — sem ela, specs sem relação com a mudança estouram os 30s e o gate reprova por ambiente. O gate mantém o Mac acordado (`caffeinate`, só no macOS).
- E2E em paralelo entre worktrees: `export E2E_PORT=41XX` (default 4173) antes do gate — a porta vale para as specs, o `webServer` e o `PUBLIC_URL` que o `SameOriginGuard` valida. O Playwright **não** reusa servidor existente (evita pegar o build de outra branch); só o loop rápido dentro do próprio worktree liga `E2E_REUSE_SERVER=true`.
- Mudança **só de visibilidade** (nenhum componente ou texto novo, só quem enxerga o que já existe) não exige as skills de design, mas **exige revisão visual por screenshot no papel afetado** (decisão N7).
- **Gate local como check do PR**: `pnpm ship:pr` roda o gate e publica o status `summary` no commit (é o check obrigatório do ruleset). Só publica com árvore limpa e commit já no remoto, e publica `failure` quando reprova. O Actions continua rodando no **push da main** (verificação em ambiente neutro depois do merge) e em **PR de fork**.
- Antes de marcar AC/DoD ou abrir PR final: invocar skill `task-done-check` (gate + visual Playwright 1280/400 + produto vs doc-005 + skills do doc-003).

## Rotas de manutenção (TASK-048)

Namespace `/api/maintenance`, sem sessão, chamado por curl, válido em dev **e** em produção (G5).
**Ele cria prata em produção** — trate o segredo como trata a senha do banco.

- Ligar: `MAINTENANCE_TOKEN` no env, mínimo 32 caracteres (`openssl rand -base64 48`).
  Variável vazia ou ausente = namespace **desligado**: nenhuma rota é registrada. Sem default, sem fallback.
- Recusa é sempre `404` idêntico ao de rota inexistente: não dá para descobrir se o namespace está ligado.
- Rate limit de 20 chamadas por minuto no namespace inteiro.
- **Se o token vazar, troque o valor e reinicie o servidor.** Não há lista de revogação; o valor É o acesso.
  Nunca escreva o token real em commit, log, print, issue ou PR — nos exemplos abaixo ele é placeholder.

```bash
export HUB_URL=https://painel.exemplo.com
export MAINTENANCE_TOKEN=<cole-o-segredo-aqui>   # nunca versionar

# Ajuste de prata: motivo obrigatório, vira lançamento `adjustment` no extrato do jogador
curl -fsS -X POST "$HUB_URL/api/maintenance/silver" \
  -H "x-maintenance-token: $MAINTENANCE_TOKEN" -H 'content-type: application/json' \
  -d '{"userId":"<uuid-do-usuario>","amount":"-1500000","reason":"estorno do split 12 pago em duplicidade"}'

# Ajuste de Buffunfa: mesma regra, outra moeda (TASK-056, F6-6). Buffunfa não tem saque; este é o
# único conserto possível, e é a única exceção à trava de saldo não-negativo — pode cravar negativo.
curl -fsS -X POST "$HUB_URL/api/maintenance/buffunfa" \
  -H "x-maintenance-token: $MAINTENANCE_TOKEN" -H 'content-type: application/json' \
  -d '{"userId":"<uuid-do-usuario>","amount":"-340","reason":"taxa de entrada cobrada em dobro"}'

# Revalidar o nick do jogador na API do Albion
curl -fsS -X POST "$HUB_URL/api/maintenance/albion-check" \
  -H "x-maintenance-token: $MAINTENANCE_TOKEN" -H 'content-type: application/json' \
  -d '{"userId":"<uuid-do-usuario>"}'

# Disparar a limpeza diária sob demanda (503 enquanto a TASK-049 não estiver na base)
curl -fsS -X POST "$HUB_URL/api/maintenance/cleanup" -H "x-maintenance-token: $MAINTENANCE_TOKEN"
```

`amount` é valor inteiro em string (Q20), na moeda da rota: positivo credita, negativo debita, zero é
recusado.
O namespace **não** loga, não cria sessão, não lê sessão e não age como outro usuário — o `userId` é
sempre alvo, nunca ator. Login sem Discord continua só no dev-login, proibido em produção pelo env.

## Timeline no Discord (TASK-076)

Canal `#timeline` com uma linha por operação que muda estado (decisões T1 a T14 no doc-005). Serve para
depurar e auditar, **não** para a guilda: mostra valores de prata e Buffunfa por inteiro.

- Ligar: admin escolhe o canal em **Configurações** (`/admin/configuracoes`, TASK-122), sem reiniciar. Vazio = timeline
  desligada e a aplicação sobe normal (T6). Com `DISCORD_BOT_ENABLED=false` também fica desligada. `DISCORD_TIMELINE_CHANNEL_ID`
  na env é só semente do primeiro boot.
- **O canal é criado pelo admin, não pelo bot** (T13). No Discord: criar canal de texto `#timeline` →
  Editar canal → Permissões → em `@everyone` negar **Ver canal**; liberar **Ver canal** só para o cargo de
  admin; no cargo (ou membro) do bot liberar **Ver canal**, **Enviar mensagens** e **Inserir links** (embeds).
  Copiar o ID (modo desenvolvedor → clique direito no canal → Copiar ID) para a env e reiniciar.
- Canal errado ou sem permissão não derruba nada: vira aviso `Timeline:` no log do servidor.
- Código: serviços injetam `TIMELINE_PUBLISHER` (`apps/server/src/domain/timeline.ts`) e chamam
  `publish(entry)` **depois do commit**, nunca dentro da transação. `publish` é síncrono, nunca lança e
  nunca espera o Discord; a fila em memória agrupa até 10 embeds por mensagem e respeita ~5 mensagens/5s.
  Reiniciar com a fila cheia perde essas linhas (aceito, T11).
- Teste: `FakeTimelinePublisher` (`apps/server/src/timeline/fake-timeline.publisher.ts`) no construtor do
  serviço, ou `AppModule.register(env, { bot: false, timeline: fake })` em teste de integração. Toda operação
  nova que muda estado precisa de teste provando o que publicou (T14, DoD).

## Mural da blacklist no Discord (TASK-114.03)

Canal que mostra a blacklist ativa: uma mensagem por pessoa, com nome, texto do mural, identificadores **do jogo** e a
data em que entrou. Serve para a staff ver quem está na lista, não para o público do servidor.

- Criar: no Discord, canal de texto (ou de anúncios) `#blacklist` → Editar canal → Permissões. Em `@everyone`, negar
  **Ver canal**; liberar **Ver canal** só para o cargo de admin/staff que deve ver o mural.
- Permissões do bot (cargo do bot ou membro do bot no canal): **Ver canal**, **Enviar mensagens**, **Inserir links**
  (embeds) e **Ver histórico de mensagens** (o bot lê as próprias mensagens para reconciliar).
- Ligar: admin escolhe o canal em **Configurações** (TASK-122), sem reiniciar. Vazio = mural desligado e a aplicação
  sobe normal. Com `DISCORD_BOT_ENABLED=false` também fica desligado. `DISCORD_BLACKLIST_CHANNEL_ID` na env é só semente.
- O canal é a fonte do que está publicado. Cada passada lê o banco e o canal inteiro (páginas de 100) e corrige a
  diferença: publica o que falta, edita o que mudou, apaga o que saiu e as duplicatas. Só toca mensagens do próprio
  bot com a marca do rodapé. Roda ao bot ficar pronto, depois de cada mudança da blacklist e a cada 10 minutos.
  Mensagem apagada à mão volta; reiniciar não duplica. Mais de 2000 mensagens no canal, ou leitura falhando em
  qualquer página, para a passada sem escrever nada.
- Situação na tela da blacklist e em `GET /api/admin/blacklist/mural` (staff e admin): desligado com o motivo,
  pendente, ligado (com a hora e a quantidade) ou erro em frase, com a última tentativa e a última que deu certo.
- O que aparece no canal: nome, texto do mural (se houver), nick do jogo, apelido, id no Albion e a data em que entrou.
  Entrada sem texto aparece mesmo assim.
- O que nunca aparece: nota interna, id do Discord, @ do Discord e quem cadastrou. Banido sem nick do jogo sai como "Pessoa sem nick do jogo". Nenhuma mensagem do mural menciona
  ou notifica alguém (`allowedMentions` vazio, e os textos digitados são escapados).
- Trocar o canal do mural (em Configurações) **não apaga** as mensagens do canal anterior: apague-as à mão
  nele, senão ficam lá sem serem mais atualizadas.

## Boas-vindas no privado (TASK-120)

Quem entra no servidor recebe no privado um embed com o botão "Registrar meu nick" (decisões NJ5 e NJ6 no doc-005). O botão abre o formulário do nick e o envio cria o mesmo pedido do `/registrar`, pelo mesmo caminho (`bot/register-nick.flow.ts`). Não cria conta: a conta nasce no envio.

- Onde ligar: na aplicação do Discord, Developer Portal → Bot → **Server Members Intent**, e reiniciar o servidor. Sem env nova.
- Como funciona: o intent `GuildMembers` entra no login só se a permissão estiver ligada. A checagem é no boot, por `GET /applications/@me` com prazo de 5 s e sem retry (`bot/bot-intents.ts`, regra pura em `domain/bot-intents.ts`).
- Sem a permissão, ou se a consulta falhar, o bot sobe normal, sem o intent, e loga `Boas-vindas no privado desligadas: ...` com o que ligar. Os comandos e os botões continuam funcionando.
- Não recebe: bot, banido, quem já tem nick aprovado, quem tem pedido pendente, e quem entrou em outro servidor. Privado fechado (50007) vira uma linha de log, nunca exceção nem mensagem pública.
- `PUBLIC_URL`, se configurada, vira o link do painel no embed. Sem ela, o embed só não cita o link.

## Uso automático de skills
Invocar skill via Skill tool sem o usuário pedir sempre que o gatilho do doc "Skills" (backlog) bater.
Resumo:
- Criar/alterar UI → `emil-design-eng` (+ `frontend-design`, `pick-ui-library`)
- Animação → `animate`, `review-animations`, `improve-animations`, `find-animation-opportunities`, `animation-vocabulary`
- Toasts → `ask-sonner`
- Explorar variações de UI → `prototype`
- Onboarding, landing, loja, conversão, retenção, economia/engajamento → `revenue-centric-design`
- Review de produto/feature estilo indie-hacker → `marclou-review`
- Verificar task antes de marcar AC/DoD, abrir PR ou fechar → `task-done-check`
- Tarefas, board, docs e decisões → Backlog.md CLI (ver bloco abaixo); gestão de tasks → agent `project-manager-backlog`

<!-- BACKLOG.MD GUIDELINES START -->
<!-- backlog.md-instructions-version: 1.50.1 -->
<CRITICAL_INSTRUCTION>

## Backlog.md Workflow

This project uses Backlog.md for task and project management.

**For every user request in this project, run `backlog instructions overview` before answering or taking action.**

Use the overview to decide whether to search, read, create, or update Backlog tasks.

Before task lifecycle actions, read the matching detailed guide:
- `backlog instructions task-creation` before creating or splitting tasks
- `backlog instructions task-execution` before planning, changing status or assignee, adding a plan or implementation notes, or implementing task work
- `backlog instructions task-finalization` before checking acceptance criteria, writing final summaries, or moving tasks to terminal statuses

Use `backlog <command> --help` before running unfamiliar commands. Help shows options, fields, and examples.

Do not edit Backlog task, draft, document, decision, or milestone markdown files directly. Use the `backlog` CLI so metadata, relationships, and history stay consistent.

</CRITICAL_INSTRUCTION>
<!-- BACKLOG.MD GUIDELINES END -->
