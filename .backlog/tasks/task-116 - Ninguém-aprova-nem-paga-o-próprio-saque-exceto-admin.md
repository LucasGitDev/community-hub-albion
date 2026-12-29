---
id: TASK-116
title: 'Ninguém aprova nem paga o próprio saque, exceto admin'
status: In Progress
assignee: []
created_date: '2026-12-29 00:04'
updated_date: '2026-12-29 00:05'
labels: []
dependencies: []
priority: high
ordinal: 19000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje quem é da staff pode aprovar e pagar o próprio saque, sem outra pessoa conferir. Decisão do usuário em 2026-12-28 (doc-005, série SS): outra pessoa da staff faz; admin é a exceção. A regra vive no servidor, dentro da transação, para valer no painel e em qualquer caminho futuro.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Staff que não é admin recebe recusa clara ao aprovar ou liquidar o próprio saque, e nada é lançado
- [ ] #2 Admin continua podendo aprovar e pagar o próprio
- [ ] #3 Staff que não é admin não abre para si um saque já pago no jogo
- [ ] #4 Pedir, ver e recusar o próprio saque não muda
- [ ] #5 Na fila, a staff vê por que não pode aprovar ou pagar o próprio, antes de clicar
- [ ] #6 O papel é lido no momento da decisão, não o da sessão antiga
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
Regra única no repositório de saques, lida dentro da transação com o papel atual do ator, para aprovar, liquidar e abrir para si já pago. Recusa própria 403 com frase clara. Na fila, o item próprio explica por que aprovar e pagar estão desligados; recusar segue. Sem migration.
<!-- SECTION:PLAN:END -->
