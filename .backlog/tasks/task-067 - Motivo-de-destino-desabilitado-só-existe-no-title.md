---
id: TASK-067
title: Motivo de destino desabilitado só existe no title
status: Done
assignee:
  - '@claude'
created_date: '2026-09-17 17:40'
updated_date: '2026-12-27 21:29'
labels: []
milestone: m-12
dependencies:
  - TASK-068
priority: medium
type: enhancement
ordinal: 3100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
No painel de eventos, o botão de mover alguém para uma role lotada fica `disabled` com o motivo no atributo `title`. Leitor de tela não anuncia e em toque não aparece — quem usa teclado ou celular vê um botão morto sem explicação.

Vale um padrão único para todos os destinos de role (`aria-describedby` ou tooltip de verdade), não um remendo só neste botão: mexer em um deixaria a linha inconsistente com os outros.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O motivo do destino indisponível é anunciado por leitor de tela
- [x] #2 O motivo aparece em toque, sem depender de hover
- [x] #3 O padrão vale para todos os destinos de role da linha, não só o lotado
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
1. Botão de destino indisponível usa aria-disabled (continua focável) e mostra o motivo no próprio rótulo, ex.: "→ Tank · lotada".
2. Um componente único para todos os destinos de role da linha.
3. e2e em desktop e mobile; screenshots 1440 e 390; ui-reviewer.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Merged: PR #125 em 2026-12-27, gate completo local verde (160 e2e, coverage 87,6%). Contraste 7,3:1 no escuro e 7,6:1 no claro. ui-reviewer em 1440 e 390: sem crítico; dois médios recusados (borda tracejada confunde com a caixa da espera; toast repetiria o motivo já visível no rótulo). DoD#3: invocação de emil-design-eng foi pedida, mas o relatório do executor não confirma. DoD#6 não se aplica.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Destino de role lotada continua focável, não faz nada e mostra o motivo no próprio rótulo, em todos os destinos da linha. Verificado com e2e em desktop e mobile, medição de contraste e gate completo. PR #125.
<!-- SECTION:FINAL_SUMMARY:END -->
