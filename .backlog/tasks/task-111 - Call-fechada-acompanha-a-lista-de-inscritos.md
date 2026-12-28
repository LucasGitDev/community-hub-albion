---
id: TASK-111
title: Call fechada acompanha a lista de inscritos
status: In Progress
assignee: []
created_date: '2026-12-28 15:56'
updated_date: '2026-12-28 23:05'
labels: []
milestone: m-12
dependencies:
  - TASK-093
references:
  - apps/server/src/bot/event-call.interactions.ts
  - apps/server/src/bot/event-voice.gateway.ts
documentation:
  - doc-005
priority: medium
type: bug
ordinal: 16000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões PE10 e ME1 no doc-005. Fechar a call libera a entrada só de quem estava inscrito naquele instante. Com a TASK-093 a lista muda com o evento em andamento: quem ganha vaga depois não consegue entrar na call fechada, e quem foi tirado continua podendo entrar. Contorno até lá: abrir e fechar a call de novo pelo menu.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Com a call fechada, quem ganha vaga pelo painel ou pela pergunta do bot passa a poder entrar sem o caller mexer na call
- [ ] #2 Com a call fechada, quem é tirado do evento perde a permissão de entrar, sem ser expulso se já estiver dentro (PE10)
- [ ] #3 Com a call aberta, nenhuma permissão é alterada
- [ ] #4 Falha do Discord não desfaz a mudança na lista e aparece para o caller ou na timeline
- [ ] #5 Depois de reiniciar o servidor o comportamento é o mesmo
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
Com a call fechada, mudança de lista (ganhar vaga, ser tirado, desistir, trocar de role) atualiza só a permissão daquela pessoa no canal de voz, depois do commit. O estado fechado é lido do Discord ou do que já é persistido, para valer depois de reiniciar. Falha do Discord vira aviso, sem desfazer a lista. PE10 e ME1.
<!-- SECTION:PLAN:END -->
