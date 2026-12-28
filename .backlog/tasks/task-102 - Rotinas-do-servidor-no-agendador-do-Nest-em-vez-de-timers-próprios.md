---
id: TASK-102
title: Rotinas do servidor no agendador do Nest em vez de timers próprios
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 15:10'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/cleanup/guild-cleanup.scheduler.ts
  - apps/server/src/events/events-signups-close.service.ts
  - apps/server/src/bot/voice-heartbeat.service.ts
priority: medium
type: chore
ordinal: 1050
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Pedido do usuário em 2026-12-28: usar o scheduler, como na albion-tesouraria (@nestjs/schedule). Três rotinas têm timer próprio: limpeza diária da guilda, fechamento de inscrições no horário e batimento de presença em call.

Ficam fora: a espera curta que agrupa entradas atrasadas na call e o ritmo de envio da timeline, que não são rotinas de horário. Redis e filas também ficam fora até existir trabalho que não pode se perder num restart.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 As três rotinas são registradas no agendador, cada uma com nome
- [x] #2 Uma passada demorada não se sobrepõe à seguinte
- [x] #3 Erro numa passada vai para o log e não impede a próxima
- [x] #4 Os intervalos e a presença medida continuam iguais aos de hoje
- [x] #5 A limpeza diária roda às 4h de Brasília, qualquer que seja o fuso do servidor; subir o servidor não dispara limpeza, e um processo suspenso no horário roda ao acordar, como hoje
- [x] #6 Com o bot desligado só a rotina de fechar inscrições é registrada, como hoje; limpeza e batimento não iniciam; e o servidor encerra sem timer pendente
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. @nestjs/schedule, com as três rotinas registradas por nome no SchedulerRegistry a partir dos start() atuais (o batimento só começa depois da reconciliação do bot).
2. Um ajudante único para não sobrepor passadas, registrar erro e limpar no encerramento.
3. A limpeza mantém o passo curto de 5 minutos comparando com o relógio; muda o cálculo do próximo horário para America/Sao_Paulo.
4. Testes com relógio falso em TZ diferentes.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
O critério sobre a limpeza foi corrigido em 2026-12-28: o texto anterior dizia que ela roda ao subir se perdeu o horário, mas o código e o comentário de guild-cleanup.scheduler.ts dizem o contrário, de propósito. O horário de hoje usa a hora local do processo, e o repositório não define TZ para o contêiner.

Critério 5 reescrito em 2026-12-28: o texto anterior pedia que testes e e2e não disparassem rotina nenhuma, mas o e2e sobe o servidor como em produção, onde fechar inscrição no horário é parte do comportamento. O comportamento não mudou em relação a antes da task.

Gate em 9077232: lint 0, race 0, typecheck ok, 1795 testes, cobertura de branch 87,65%, e2e 170 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas, dead code 11 (aviso). Critérios sobre registro, sobreposição, erro no log e encerramento: testes do ajudante Routine, das três rotinas e app.module.schedule.test.ts. Horário: testes com relógio falso e com o processo em UTC, São Paulo e Tóquio. DoD 4, 6 e 7 não se aplicam: sem UI, sem mudança em sessão, prata ou saque, só no agendamento. Nenhuma skill do doc-003 se aplica. Não testado com o bot ligado a um servidor real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Limpeza diária, fechamento de inscrições e batimento de presença registrados por nome no agendador do Nest, com um ajudante que não sobrepõe passadas e não para em erro. A limpeza roda às 4h de Brasília em qualquer fuso de servidor. PR #134.
<!-- SECTION:FINAL_SUMMARY:END -->
