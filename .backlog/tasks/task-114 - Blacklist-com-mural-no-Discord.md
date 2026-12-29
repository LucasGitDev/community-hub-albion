---
id: TASK-114
title: Blacklist com mural no Discord
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 13:27'
labels: []
milestone: m-12
dependencies:
  - TASK-112
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1320
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL2 a BL8 no doc-005. Lista de pessoas vetadas com vários identificadores, alimentada pelo banimento e à mão, com aviso à staff e mural num canal do Discord. Referência: TASK-250 da tesouraria. Entregue em subtasks.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Todas as subtasks entregues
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

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
As quatro subtasks estão Done, cada uma com o próprio gate e PR; as evidências estão nelas. Pendências de texto do mural seguem na TASK-096. Mural, aviso e comando não foram testados em um Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Blacklist completa: dados e entrada pelo banimento, tela no painel, mural no Discord, aviso à staff e comando /blacklist.
<!-- SECTION:FINAL_SUMMARY:END -->
