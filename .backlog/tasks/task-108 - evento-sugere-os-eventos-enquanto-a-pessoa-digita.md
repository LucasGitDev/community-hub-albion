---
id: TASK-108
title: /evento sugere os eventos enquanto a pessoa digita
status: To Do
assignee: []
created_date: '2026-12-28 13:51'
labels: []
milestone: m-12
dependencies:
  - TASK-052.02
references:
  - apps/server/src/bot/event.command.ts
priority: medium
type: enhancement
ordinal: 2200
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje é preciso digitar o nome ou o código do evento.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A sugestão mostra nome, código e estado, e aceita busca por qualquer um dos dois
- [ ] #2 Só aparecem eventos em que a pessoa pode fazer aquela ação e em que a ação cabe
- [ ] #3 Digitar o código à mão continua funcionando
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
