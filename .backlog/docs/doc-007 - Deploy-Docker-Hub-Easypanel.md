---
id: doc-007
title: Deploy (Docker Hub + Easypanel)
type: guide
created_date: '2026-09-15 12:56'
updated_date: '2026-12-28 14:48'
---
Deploy de produção: **GitHub Actions → Docker Hub → Easypanel**.

## Pipeline
1. PR: workflow `quality-gate` (não publica).
2. PR mergeado = push na `main`: roda `quality-gate`.
3. Gate verde → workflow `deploy` (`workflow_run`): checkout do commit aprovado, build `linux/amd64`, push `latest` + `sha-<commit>` no Docker Hub, chama o webhook do Easypanel e espera a produção responder com o commit publicado (ver "Versão no ar").
4. Manual: Actions > deploy > Run workflow (publica a `main` atual).

Gate vermelho na `main` não publica nada.

## Configuração no GitHub (Settings > Secrets and variables > Actions)
| Tipo | Nome | Valor |
|---|---|---|
| Secret | `DOCKERHUB_USERNAME` | usuário do Docker Hub |
| Secret | `DOCKERHUB_TOKEN` | Access Token do Docker Hub (Read & Write) |
| Secret | `EASYPANEL_DEPLOY_WEBHOOK` | URL do Deploy Webhook do serviço no Easypanel (sem ele, só publica a imagem) |
| Secret | `HUB_URL` | endereço público do painel; obrigatório quando há webhook, porque é nele que o deploy confere a versão |
| Variable (opcional) | `DOCKERHUB_IMAGE` | padrão `<DOCKERHUB_USERNAME>/albion-hub` |

## Versão no ar (TASK-100)
- `GET /api/version` devolve versão, commit e data do build. O painel mostra versão e commit no menu.
- `APP_VERSION`, `APP_COMMIT` e `APP_BUILT_AT` são gravados na imagem durante o build. **Não** definir no Easypanel.
- Depois do webhook, `scripts/verify-deploy.mjs` consulta `/api/version` por até 10 minutos. O deploy só fica verde quando o commit no ar é o publicado, ou um mais novo que o contém.
- Deploy vermelho em "Confirma a versão no ar": o webhook foi aceito, mas a versão não subiu. A mensagem diz qual commit está no ar; o motivo está nos logs do serviço no Easypanel.
- O caminho local (`scripts/local-pipeline.mjs deploy`) faz a mesma confirmação, com `HUB_URL` no `.env.deploy`.
- `/api/health` continua sendo o healthcheck e não informa versão.

## Easypanel
- **Postgres**: serviço Postgres 17 do Easypanel; usar a URL interna em `DATABASE_URL`.
- **App**: serviço do tipo imagem Docker `usuario/albion-hub:latest`, porta interna `3000`, domínio com HTTPS.
- **Healthcheck**: `GET /api/health` (200 ok; 503 quando o banco cai).
- **Migrations**: aplicadas no boot (`RUN_MIGRATIONS=true`, padrão da imagem).

### Variáveis do app
| Variável | Exemplo / nota |
|---|---|
| `DATABASE_URL` | URL interna do Postgres do Easypanel |
| `DISCORD_TOKEN` | token do bot |
| `GUILD_ID` | ID do servidor |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | app OAuth2 |
| `PUBLIC_URL` | `https://dominio-do-painel` (https obrigatório em produção) |
| `BOOTSTRAP_ADMIN_DISCORD_IDS` | IDs Discord dos primeiros admins |
| `SESSION_TTL_DAYS` | `30` |
| `ALBION_REGION` | `americas` (TASK-016) |
| `DISCORD_MEMBER_ROLE_ID` | `1547413631627698327` (TASK-014) |
| `DISCORD_STAFF_CHANNEL_ID` | `1549401951924650025` (TASK-015) |
| `DISCORD_EVENTS_CHANNEL_ID` | canal onde o bot publica o embed de inscrição dos eventos (TASK-022) |
| `DISCORD_WAITING_VOICE_CHANNEL_ID` | `1549544894710808696` — canal de voz fixo "Aguardando Evento"; o start só arrasta quem estiver nele (TASK-024, Q29) |
| `DISCORD_EVENT_CATEGORY_ID` | `1547413743082934394` — categoria onde o canal de voz do evento é criado no start e apagado no finish (TASK-024, Q28) |

Nunca definir `AUTH_DEV_LOGIN` em produção (a app recusa subir).

### Discord
- Redirect OAuth2: `<PUBLIC_URL>/api/auth/discord/callback`.
- Convite do bot com escopos `bot` + `applications.commands` e permissões: Ver canais, Enviar mensagens, Inserir links, Conectar, Mover membros, Gerenciar apelidos, Gerenciar cargos, Gerenciar canais (criar/apagar o canal de voz do evento, TASK-024). O cargo do bot precisa ficar acima do cargo Membro.
