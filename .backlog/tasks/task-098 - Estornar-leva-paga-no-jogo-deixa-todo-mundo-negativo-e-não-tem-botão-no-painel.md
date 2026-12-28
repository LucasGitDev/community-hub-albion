---
id: TASK-098
title: Estornar leva paga no jogo deixa todo mundo negativo e não tem botão no painel
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:34'
updated_date: '2026-12-28 14:51'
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
- [x] #1 Um teste reproduz o saldo negativo antes da correção
- [x] #2 Estornar uma leva desfaz o crédito e o pago no jogo juntos: o saldo de cada pessoa volta ao que era antes da confirmação
- [x] #3 Quem teve o pago no jogo desfeito antes não é estornado em dobro
- [x] #4 Quem já sacou da carteira a prata da leva fica devendo só o que sacou, e a tela avisa quem são antes de confirmar
- [x] #5 Staff e admin estornam a leva pelo painel, com motivo obrigatório e confirmação que mostra pessoas e total
- [x] #6 A leva estornada aparece marcada como estornada, com quem, quando e por quê
- [x] #7 Depois do estorno dá para montar uma leva nova no mesmo evento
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
1. Teste que reproduz o saldo negativo antes de corrigir.
2. Migration 0033: loot_splits ganha reversed_at, reversed_by e reversal_reason, preenchidos para levas já estornadas a partir dos lançamentos de estorno.
3. reverseLootSplit estorna, na mesma transação e na mesma trava, os créditos da leva e os pagos no jogo ainda ativos. Pago já desfeito fica de fora.
4. Prévia só para staff e admin: por pessoa, o que sai, o que volta e o saldo final; quem ficaria negativo aparece antes de confirmar.
5. Painel: botão com motivo obrigatório; leva estornada marcada com quem, quando e por quê. Evento arquivado segue sem estorno (Q26).
6. Timeline: um registro por leva, com a lista de pessoas.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em 02c97a4: lint 0, race 0, typecheck ok, 1773 testes, cobertura de branch 87,65%, e2e 170 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas, dead code 11 (aviso). AC1: antes da correção o teste dava -666.700. AC2 e AC3: casos (a), (b), (c), (e), (f) e (g) em loot-split.integration.test.ts. AC4: caso (d) e a prévia em loot-split.http.test.ts. AC5, AC6 e AC7: e2e/split-reverse-leva.spec.ts, desktop e mobile. Permissão: caller e membro 403, sem sessão 401.
Revisão de segurança (Haiku, leitura do código) sem achado crítico. Ela apontou uma corrida de saldo, que não foi reproduzida como falha: a chave estrangeira do ledger já fazia o pedido esperar. O teste reproduziu o estorno abortado ao cruzar com a aprovação de saque, corrigido travando as contas antes dos saques. Evento arquivado passou a ser conferido dentro da transação.
Revisão visual por ui-reviewer sem crítico; os ajustes médios foram aplicados depois dela e conferidos por screenshot em 390 e 1440 px, sem nova rodada do ui-reviewer.
Limite conhecido: a aprovação de saque não reconfere saldo. Um pedido que já estava na fila pode ser pago depois do estorno; a prévia avisa e pede para recusar.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Estornar uma leva agora desfaz o crédito e o pago no jogo juntos, numa transação. O painel mostra por pessoa o que sai e o saldo depois, avisa quem fica devendo e quem tem saque na fila, exige motivo e marca a leva como estornada. Migration 0033. PR #133.
<!-- SECTION:FINAL_SUMMARY:END -->
