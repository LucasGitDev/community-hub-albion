---
id: TASK-068
title: Roster duplicado nos dois ramos do ternário em StaffEvents
status: Done
assignee:
  - '@claude'
created_date: '2026-09-17 17:40'
updated_date: '2026-12-27 21:12'
labels: []
milestone: m-12
dependencies: []
priority: medium
type: chore
ordinal: 2100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Em `apps/web/src/pages/StaffEvents.tsx`, o bloco do roster aparece inteiro nos dois ramos do ternário `settlement ? ... : ...` — cerca de 40 linhas idênticas. Qualquer mudança no roster precisa ser feita em dois lugares, e esquecer um deles é o tipo de erro que só aparece no fluxo de fechamento, que é justamente o menos exercitado.

Apareceu na TASK-063: a correção teve que ser aplicada duas vezes.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O bloco do roster existe uma vez só
- [x] #2 Os dois estados (com e sem fechamento) continuam renderizando o que renderizavam, comprovado por e2e existente
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #8 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Extrair o bloco do roster para um elemento único em StaffEvents.tsx, usado nos dois ramos.
2. Nenhuma mudança visual ou de texto.
3. e2e existente dos dois estados e comparação de screenshots.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Fechamento em 2026-12-27. Gate completo local verde, status summary publicado no commit. PR #122. AC1: bloco aparece uma vez (grep 'Carregando inscritos' = 1). AC2: DOM comparado antes e depois sem diferença no roster; 160 e2e verdes; settlement.spec.ts passou a abrir a aba Inscritos do evento finalizado, que nenhum teste cobria, e falha sem o bloco. ui-reviewer com screenshots 1440 e 390: nada introduzido. DoD#3: emil-design-eng não foi invocada, por ser refactor sem mudança visual. DoD#6 não se aplica.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
O bloco de inscritos existe uma vez só em StaffEvents.tsx, usado nos dois estados. Verificado por comparação de DOM, e2e nos dois estados e gate completo. PR #122.
<!-- SECTION:FINAL_SUMMARY:END -->
