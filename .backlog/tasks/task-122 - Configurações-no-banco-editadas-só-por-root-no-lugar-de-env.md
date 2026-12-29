---
id: TASK-122
title: 'Configurações no banco, editadas só por root, no lugar de env'
status: In Progress
assignee: []
created_date: '2026-12-29 20:31'
updated_date: '2026-12-29 20:32'
labels:
  - api
  - web
  - bot
dependencies: []
references:
  - apps/server/src/config/env.ts
priority: high
type: feature
ordinal: 25000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Regra do usuário em 2026-12-29: como na albion-tesouraria, o hub não usa env para parâmetro de funcionamento, e sim configurações que só root edita no painel. Hoje canais, cargo Membro, categoria de voz, emoji da Buffunfa e região do Albion são env, e mudar qualquer um exige mexer no EasyPanel e reiniciar. No hub, root é o papel admin, que já tem acesso total: nenhuma permissão por pessoa dá acesso às configurações.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Admin vê e muda no painel os canais (staff, eventos, timeline, mural da blacklist), a voz de espera, a categoria de voz, o cargo Membro, o emoji da Buffunfa e a região do Albion
- [ ] #2 A mudança vale sem reiniciar o servidor, inclusive ligar e desligar timeline, mural e conferência no Albion
- [ ] #3 No primeiro deploy os valores que estão nas envs passam para o banco sem ninguém digitar, e valor já gravado nunca é sobrescrito pela env
- [ ] #4 Quem não é admin, mesmo com todas as permissões, recebe 403 na API e não vê a tela
- [ ] #5 O servidor sobe sem essas envs; o que falta configurar aparece na tela e não derruba o bot
- [ ] #6 Canais, cargos e categorias são escolhidos pelo nome quando o bot está ligado, e valor de tipo errado é recusado com o motivo
- [ ] #7 Cada mudança publica na timeline quem mudou, o quê, de que valor para qual
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [ ] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [ ] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [ ] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [ ] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Tabela e catálogo de configurações, com leitura em memória. 2. Bot e serviços leem na hora do uso. 3. Primeiro boot copia o que está na env. 4. API só de admin, com validação no Discord e avisos. 5. Tela Configurações, só computador.
<!-- SECTION:PLAN:END -->
