---
id: TASK-107
title: Comando /saldo
status: In Progress
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 13:40'
labels: []
milestone: m-12
dependencies: []
documentation:
  - doc-005
priority: medium
type: feature
ordinal: 2300
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O membro vê o próprio saldo no Discord sem abrir o painel, como na albion-tesouraria (apps/server/src/bot/saldo.command.ts).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Mostra prata disponível, reservada em saque e Buffunfa, com os últimos lançamentos
- [ ] #2 Só quem usou o comando vê a resposta
- [ ] #3 Quem não tem conta ou está banido recebe uma orientação clara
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
1. Função pura que monta o embed com prata disponível, reservada, Buffunfa e últimos lançamentos. 2. Comando efêmero que usa as mesmas leituras da carteira do painel. 3. Testes comparando os números com a API da carteira e fiação com o bot ligado.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em andamento.
<!-- SECTION:NOTES:END -->
