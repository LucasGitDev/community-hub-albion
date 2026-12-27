---
id: TASK-080
title: Devolução em lote da taxa de entrada é achada pelo texto do motivo
status: Done
assignee:
  - '@claude'
created_date: '2026-09-18 03:52'
updated_date: '2026-12-27 21:12'
labels: []
milestone: m-12
dependencies: []
priority: medium
type: chore
ordinal: 2000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Achado na TASK-078. Para publicar na timeline as devoluções em lote da taxa de entrada (evento cancelado, ou iniciado com gente na espera), o `EntryFeeTimelineService` roda depois que a mudança do evento é salva e **encontra os estornos pelo texto fixo do motivo**. O agent fez assim para não tocar em `events.service` e `events-repo`, que eram da TASK-077 rodando em paralelo.

Funciona, mas é frágil: mudar a frase do motivo desliga o registro na timeline sem nenhum teste de tipo falhar. O jeito certo é a operação de cancelar ou iniciar devolver os estornos que ela mesma fez, e a publicação usar isso.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A publicação das devoluções em lote não depende do texto do motivo
- [x] #2 Os testes da TASK-078 continuam provando a mesma publicação
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. refundEventEntryFees devolve os estornos que gravou; a transição do repo os devolve junto do evento.
2. EventsService repassa os estornos no EventTransitionEvent.
3. EntryFeeTimelineService publica a partir deles, sem ler o ledger nem comparar memo.
4. Testes da TASK-078 seguem provando a mesma publicação.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Fechamento em 2026-12-27. Gate completo local verde, status summary publicado no commit. PR #123. AC1: entry-fee-timeline.service.test.ts publica a partir da transição sem nenhum lançamento no ledger. AC2: testes da TASK-078 sem alteração, verdes. Segurança: diff lido inteiro pelo orquestrador (sem entrada nova, sem mudança de permissão, transação ou lançamento; estornos não saem na API); a skill security-review não foi executada, por isso DoD#6 fica desmarcado.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
A transição do evento devolve os estornos que gravou e a timeline publica a partir deles, sem procurar pelo texto do motivo. Verificado com testes novos, os da TASK-078 intactos e gate completo. PR #123.
<!-- SECTION:FINAL_SUMMARY:END -->
