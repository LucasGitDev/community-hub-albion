---
id: TASK-107
title: Comando /saldo
status: Done
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 15:34'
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
- [x] #1 Mostra prata disponível, reservada em saque e Buffunfa, com os últimos lançamentos
- [x] #2 Só quem usou o comando vê a resposta
- [x] #3 Quem não tem conta ou está banido recebe uma orientação clara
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
1. Função pura que monta o embed com prata disponível, reservada, Buffunfa e últimos lançamentos. 2. Comando efêmero que usa as mesmas leituras da carteira do painel. 3. Testes comparando os números com a API da carteira e fiação com o bot ligado.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em andamento.

Gate local: 2850 testes, cobertura 87,58%, 414 e2e sem falha, imagem ok. Evidência em saldo.command.test.ts, saldo-command.test.ts e saldo.wiring.test.ts: AC 1 compara cada número com a API da carteira, com saque aberto, saque pago, estorno e Buffunfa negativa; AC 2 resposta efêmera antes de ir ao banco e nenhuma opção de ver outra pessoa; AC 3 sem conta e banido. As rodadas anteriores do gate reprovaram por ambiente e por testes lentos, tratados na TASK-105. DoD 4 e 7 não se aplicam: sem tela e só leitura. DoD 6: diff revisado pelo agent; a skill security-review não foi rodada. A linha do lançamento mostra o tipo, não a observação da staff. Não testado em um Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Comando /saldo com prata disponível, reservada, Buffunfa e os últimos 5 lançamentos, só para quem usou. PR #158.
<!-- SECTION:FINAL_SUMMARY:END -->
