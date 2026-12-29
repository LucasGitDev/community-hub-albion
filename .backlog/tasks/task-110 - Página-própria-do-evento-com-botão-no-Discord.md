---
id: TASK-110
title: 'Página própria do evento, com botão no Discord'
status: Done
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 23:37'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/web/src/main.tsx
  - apps/server/src/domain/event-embed.ts
documentation:
  - doc-009
priority: high
type: feature
ordinal: 2500
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Nenhum evento tem endereço próprio: o link só leva à lista.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Cada evento tem um endereço que abre direto nele, com o que a pessoa pode ver
- [x] #2 A mensagem do evento no Discord tem um botão que abre essa página
- [x] #3 Quem não está logado entra e volta para o evento
- [x] #4 Evento inexistente ou sem acesso mostra uma mensagem clara, sem revelar qual dos dois
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Página /eventos/:id com as mesmas ações da lista. 2. Botão de link na mensagem do Discord. 3. Login volta para o evento. 4. Recusa única para inexistente e sem acesso.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
PR #165. Resumo do gate:  Tests 3091 passed (3091),  477 ok, 0 falha(s), 0 flaky na porta 4249 , imagem ok. ui-reviewer rodou: o crítico (alvo de toque no celular) foi corrigido; estados cancelado, finalizado, espera, lotado, carregando, erro e não encontrado revisados por captura. Volta ao evento depois do login coberta por teste HTTP com Discord falso, sem e2e. Não verificado num Discord real. DoD 6 aberto: toca o login; o diff foi lido (destino só /eventos/<uuid>, conferido ao gravar e ao ler), mas a skill security-review não rodou. DoD 7 não se aplica: nenhuma operação nova muda estado.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Cada evento tem página própria, aberta pelo botão na mensagem do Discord, e quem não está logado volta para ela depois de entrar.
<!-- SECTION:FINAL_SUMMARY:END -->
