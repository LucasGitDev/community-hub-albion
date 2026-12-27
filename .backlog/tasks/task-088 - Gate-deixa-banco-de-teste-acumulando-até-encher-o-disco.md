---
id: TASK-088
title: Gate deixa banco de teste acumulando até encher o disco
status: Done
assignee:
  - '@claude'
created_date: '2026-09-21 15:04'
updated_date: '2026-12-27 21:45'
labels: []
milestone: m-12
dependencies: []
priority: high
type: chore
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Achado na TASK-087: o Postgres de teste (`localgate-postgres-1`) chegou a **1320 bancos** e 99% do volume, e duas suítes falharam com `53100` (sem espaço). Cada suíte de integração cria o seu banco (`albion_hub_*_<sufixo>`) e ninguém apaga depois; a cada rodada de gate, em cada worktree, nascem dezenas.

Hoje foram apagados à mão os bancos das tasks já mergeadas, mas isso volta na próxima leva de tasks em paralelo. Restam 335.

A correção é o gate (ou o helper de teste) apagar o que criou ao terminar, e não depender de ninguém lembrar.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Rodar o gate completo não deixa banco de teste para trás
- [x] #2 Uma suíte interrompida no meio não impede a limpeza da próxima rodada
- [x] #3 A limpeza não apaga o banco de desenvolvimento nem o de outra worktree rodando em paralelo
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. globalSetup do vitest cria um banco-base exclusivo por rodada e aponta TEST_DATABASE_URL para ele; as suítes derivam os nomes dali, sem editar nenhuma.
2. Conexão mantida aberta durante a rodada, com application_name da rodada, serve de prova de vida.
3. Teardown apaga os bancos da rodada; o setup varre os de rodadas sem conexão viva (interrompidas).
4. Só bancos com o prefixo e formato da rodada são candidatos: dev e outras worktrees ficam de fora.
5. Provar com teste: limpeza normal, rodada interrompida, rodada paralela viva.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Merged: PR #127 em 2026-12-27, gate completo local verde. AC1: lista de bancos idêntica antes e depois do gate completo. AC2: kill -9 no meio, 16 bancos deixados, limpos pela rodada seguinte. AC3: queda da conexão de prova reproduzida como falha no código anterior e corrigida com heartbeat e dupla checagem; 5 de 5 rodadas paralelas sem perda. Um sumiço observado antes da correção não teve causa provada. DoD#3, #4, #6 e #7 não se aplicam (sem UI, dinheiro ou operação de produto).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Cada rodada de teste cria e apaga o próprio conjunto de bancos, varre o que rodadas mortas deixaram e não toca nos de rodadas vivas. Verificado com gate completo, kill -9 e 5 rodadas paralelas. PR #127.
<!-- SECTION:FINAL_SUMMARY:END -->
