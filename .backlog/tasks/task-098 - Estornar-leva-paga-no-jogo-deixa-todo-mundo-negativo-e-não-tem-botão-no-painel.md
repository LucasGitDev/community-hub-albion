---
id: TASK-098
title: Estornar leva paga no jogo deixa todo mundo negativo e não tem botão no painel
status: To Do
assignee: []
created_date: '2026-12-28 13:34'
labels: []
milestone: m-12
dependencies:
  - TASK-097
references:
  - packages/db/src/loot-split-repo.ts
  - apps/web/src/components/EventSettlement.tsx
documentation:
  - doc-005
priority: high
type: bug
ordinal: 1100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O estorno de uma leva confirmada desfaz os créditos do split, mas não os débitos do pago no jogo, que apontam para o saque e não para o split. Resultado: cada pessoa marcada como paga fica devendo o valor inteiro, e saldo negativo bloqueia saque.

Além disso o painel diz que a staff estorna os lançamentos, e não existe botão: só a rota da API.

Achado por leitura do código em 2026-12-28; falta um teste que reproduza.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Um teste reproduz o saldo negativo antes da correção
- [ ] #2 Estornar uma leva desfaz o crédito e o pago no jogo juntos: o saldo de cada pessoa volta ao que era antes da confirmação
- [ ] #3 Quem teve o pago no jogo desfeito antes não é estornado em dobro
- [ ] #4 Quem já sacou da carteira a prata da leva fica devendo só o que sacou, e a tela avisa quem são antes de confirmar
- [ ] #5 Staff e admin estornam a leva pelo painel, com motivo obrigatório e confirmação que mostra pessoas e total
- [ ] #6 A leva estornada aparece marcada como estornada, com quem, quando e por quê
- [ ] #7 Depois do estorno dá para montar uma leva nova no mesmo evento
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
