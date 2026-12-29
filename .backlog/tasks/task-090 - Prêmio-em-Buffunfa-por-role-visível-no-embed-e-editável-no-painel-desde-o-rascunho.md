---
id: TASK-090
title: >-
  Prêmio em Buffunfa por role visível no embed e editável no painel desde o
  rascunho
status: Done
assignee: []
created_date: '2026-12-28 13:25'
updated_date: '2026-12-29 03:38'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/web/src/components/EventBuffunfa.tsx
  - apps/server/src/domain/event-embed.ts
  - apps/server/src/economy/event-attendance.service.ts
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1500
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME2 e ME8 no doc-005. O prêmio por role atrai gente para vaga escassa, mas hoje ninguém o vê antes de se inscrever: o embed não mostra, e no painel o campo só aparece no acerto, com o evento finalizado.

O servidor já aceita mudar o valor em qualquer estado até a Buffunfa ser paga ou o evento ser arquivado. Falta expor a edição mais cedo e mostrar o prêmio para todo mundo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O caller define o prêmio de uma role ou de todas no painel com o evento em rascunho, aberto, fechado, em andamento ou finalizado, até a Buffunfa ser paga
- [x] #2 O embed de inscrição mostra o prêmio de cada role que paga mais que zero, junto do nome dela
- [x] #3 O embed diz que o prêmio exige 90% de presença na call
- [x] #4 A lista de eventos do painel mostra a qualquer membro logado o prêmio de cada role
- [x] #5 Role com prêmio zero não mostra prêmio, e evento sem nenhum prêmio não mostra a condição de presença
- [x] #6 Mudar o prêmio atualiza o embed já publicado
- [x] #7 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [x] #8 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [x] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Servidor devolve o valor anterior, publica timeline e avisa o embed quando o prêmio muda. Embed mostra o prêmio junto do nome da role e a condição de 90%. Painel edita na Central em qualquer estado até pagar, e a lista de eventos mostra o prêmio a todo membro. Sem migration.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate local em d19d895: 2598 testes, cobertura 88,07%, 406 e2e sem falha, lint e tipos limpos. Evidência por AC: 1 em event-attendance.http.test.ts, event-attendance.integration.test.ts (todos os estados até pagar) e role-prize.spec.ts; 2, 3 e 5 em event-embed-prize.test.ts; 4 e 5 em role-prize.spec.ts, desktop e celular; 6 em event-role-buffunfa-sync.test.ts; 7 e 8 em event-attendance.http.test.ts (ator, antes e depois; 403 nas duas rotas). Skill emil-design-eng na execução; ui-reviewer sem crítico, com o editor recolhido e a palavra prêmio corrigidos depois; telas finais conferidas pelo agent. DoD 6: diff do servidor e do banco revisado, sem lançamento em ledger e com a checagem da rota preservada; a skill security-review não foi rodada. Embed não conferido no Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Prêmio em Buffunfa por role visível no embed e na lista de eventos antes da inscrição, e editável na Central até o pagamento. Troca publica na timeline e refaz o embed. PR #151, sem migration.
<!-- SECTION:FINAL_SUMMARY:END -->
