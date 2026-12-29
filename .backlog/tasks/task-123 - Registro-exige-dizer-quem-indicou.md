---
id: TASK-123
title: Registro exige dizer quem indicou
status: In Progress
assignee: []
created_date: '2026-12-29 20:35'
updated_date: '2026-12-29 20:35'
labels:
  - api
  - web
  - bot
dependencies: []
priority: high
type: feature
ordinal: 26000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Pedido do usuário em 2026-12-29, por suspeita de espião na guilda: daqui em diante todo registro de nick, por qualquer caminho, precisa dizer quem indicou. Hoje a indicação é opcional no /registrar e nem é perguntada no formulário do privado e no painel. Muda o critério 1 da TASK-074, que deixava registrar sem indicação.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Quem ainda não é membro aprovado não registra o nick sem dizer quem indicou, no /registrar, no formulário do privado e no painel
- [ ] #2 Quem indicou precisa ser um membro ativo, com nick aprovado; a recusa não revela se a pessoa citada está banida ou saiu
- [ ] #3 Registro recusado não cria conta, pedido nem indicação
- [ ] #4 A staff vê quem indicou no pedido do canal e na fila do painel antes de aprovar, e pedido antigo sem indicação aparece destacado
- [ ] #5 Membro aprovado que troca de nick e quem já declarou não são perguntados de novo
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
1. Regra no serviço único de registro. 2. Campo no /registrar, no formulário do privado e no painel. 3. Quem indicou no pedido da staff, no Discord e na fila do painel.
<!-- SECTION:PLAN:END -->
