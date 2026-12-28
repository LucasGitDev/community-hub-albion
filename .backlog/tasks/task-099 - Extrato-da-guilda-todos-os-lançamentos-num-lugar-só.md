---
id: TASK-099
title: 'Extrato da guilda: todos os lançamentos num lugar só'
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-28 13:34'
updated_date: '2026-12-28 14:40'
labels: []
milestone: m-12
dependencies: []
references:
  - packages/db/src/ledger-repo.ts
  - apps/server/src/economy/member-ledger.controller.ts
  - apps/web/src/components/ledger.tsx
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1200
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje a staff só vê extrato abrindo membro por membro. Falta uma visão de toda a prata e Buffunfa que andou, como a aba Extrato da Carteira da Guilda na albion-tesouraria (apps/web/src/pages/saldo/ExtratoTab.tsx e apps/server/src/economy/wallet.controller.ts), pedida pelo usuário depois de um evento real.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Staff e admin veem os lançamentos de todos em ordem do mais novo, com pessoa, tipo, valor, moeda, origem, autor e data
- [ ] #2 Filtra por pessoa, tipo, moeda, período e evento, e o filtro fica no endereço da página
- [ ] #3 Do lançamento de um split chega ao evento, e do evento chega aos lançamentos dele
- [ ] #4 Estorno e lançamento original aparecem ligados um ao outro
- [ ] #5 Paginar não pula nem repete lançamento, mesmo com vários no mesmo instante
- [ ] #6 Exporta em CSV o que está filtrado, e um nome começando com sinal de fórmula não vira fórmula na planilha
- [ ] #7 Membro e caller recebem 403
- [ ] #8 Usável em 390px sem rolagem lateral da página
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
Parte 1, API:
1. Consulta única do extrato da guilda em packages/db, com filtros de pessoa, tipo, moeda, período e evento, keyset existente (beforeCursor) e ligação entre original e estorno.
2. O filtro de evento junta as três origens: evento, levas do evento e saques ligados às levas.
3. GET /api/admin/ledger e GET /api/admin/ledger.csv, para quem lê qualquer carteira. Membro e caller recebem 403.
4. CSV em lotes, com neutralização de fórmula.
Parte 2, painel:
5. Página Extrato da guilda, filtros no endereço, links entre evento e lançamentos, uso em 390px.
Sem migration: a 098 está com a 0033 em andamento.
<!-- SECTION:PLAN:END -->
