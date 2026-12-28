---
id: TASK-106
title: Falha ao dar cargo ou apelido aparece para a staff
status: In Progress
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 23:47'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/bot/discord-member-sync.service.ts
documentation:
  - doc-005
priority: high
type: bug
ordinal: 1700
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Quando a staff aprova um pedido de nick e o Discord recusa o cargo ou o apelido, só o log do servidor sabe: a aprovação parece ter dado certo e o membro fica sem cargo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A staff vê no painel e na timeline que o cargo ou o apelido falhou, de quem e por quê, em linguagem clara
- [ ] #2 Dá para tentar de novo sem aprovar outra vez
- [ ] #3 Falha do Discord não desfaz a aprovação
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
Falha guardada por pessoa e por ação (apelido, cargo), criada quando o Discord recusa e apagada quando dá certo. Timeline depois da tentativa. A tela de pedidos de nick mostra quem ficou sem cargo ou apelido, o motivo em linguagem clara e Tentar de novo, que reaplica pelo mesmo serviço sem decidir outra vez. Banido não recebe cargo. Sem repetição automática.
<!-- SECTION:PLAN:END -->
