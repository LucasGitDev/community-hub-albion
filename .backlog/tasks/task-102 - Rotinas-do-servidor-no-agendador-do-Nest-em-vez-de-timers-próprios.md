---
id: TASK-102
title: Rotinas do servidor no agendador do Nest em vez de timers próprios
status: To Do
assignee: []
created_date: '2026-12-28 13:50'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/cleanup/guild-cleanup.scheduler.ts
  - apps/server/src/events/events-signups-close.service.ts
  - apps/server/src/bot/voice-heartbeat.service.ts
priority: medium
type: chore
ordinal: 1500
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Pedido do usuário em 2026-12-28: usar o scheduler, como na albion-tesouraria (@nestjs/schedule). Três rotinas têm timer próprio: limpeza diária da guilda, fechamento de inscrições no horário e batimento de presença em call.

Ficam fora: a espera curta que agrupa entradas atrasadas na call e o ritmo de envio da timeline, que não são rotinas de horário. Redis e filas também ficam fora até existir trabalho que não pode se perder num restart.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 As três rotinas são registradas no agendador, cada uma com nome
- [ ] #2 A limpeza diária roda no horário configurado no fuso do Brasil e, se o servidor estava fora do ar nesse horário, roda ao voltar como hoje
- [ ] #3 Uma passada demorada não se sobrepõe à seguinte
- [ ] #4 Erro numa passada vai para o log e não impede a próxima
- [ ] #5 Os intervalos e a presença medida continuam iguais aos de hoje
- [ ] #6 Testes e e2e não disparam rotina sozinhos, e o servidor encerra sem timer pendente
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
