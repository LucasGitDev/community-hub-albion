---
id: TASK-114.04
title: 'Blacklist: aviso à staff e comando no Discord'
status: In Progress
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 12:58'
labels: []
milestone: m-12
dependencies:
  - TASK-114.01
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1360
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL5 e BL8. Aviso no canal da staff e comando /blacklist.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Entrar no servidor, registrar nick ou se inscrever em evento avisa a staff quando a pessoa está na lista, dizendo por qual identificador coincidiu
- [ ] #2 A mesma pessoa e o mesmo tipo geram no máximo um aviso em 24 horas, mesmo com reinício
- [ ] #3 O aviso não bloqueia nem atrasa a ação da pessoa, e ela não fica sabendo
- [ ] #4 A staff adiciona, consulta e tira pelo comando, com resposta só para quem usou
- [ ] #5 Quem não é staff ou está banido é recusado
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
1. Tabela de avisos com reserva atômica de 24 h por pessoa e tipo. 2. Aviso no canal da staff ao entrar no servidor, registrar nick e se inscrever, fora do caminho da resposta e sem a nota interna. 3. Comando /blacklist adicionar, consultar e tirar, chamando o BlacklistService do painel com a mesma permissão.
<!-- SECTION:PLAN:END -->
