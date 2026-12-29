---
id: TASK-114.02
title: 'Blacklist: tela no painel'
status: In Progress
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 00:15'
labels: []
milestone: m-12
dependencies:
  - TASK-114.01
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1340
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL3, BL4, BL7 e BL8. Página da staff com a lista, busca e formulário.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A staff vê quem está na lista, por quê, desde quando e quem colocou, com busca por qualquer identificador
- [ ] #2 Dá para adicionar alguém de fora ou a partir de um membro, com os dados conhecidos preenchidos
- [ ] #3 Editar e tirar pedem confirmação do que vai mudar no mural
- [ ] #4 O formulário separa o texto do mural da nota interna e avisa que o mural é visível a outras pessoas
- [ ] #5 O diálogo de banir mostra e deixa editar o texto do mural
- [ ] #6 Carregando, vazio, erro e sem permissão tratados, em 1440 e 390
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
Página da staff sobre a API da 114.01: lista paginada com busca e filtro, adicionar de fora ou a partir de membro, editar e tirar com confirmação mostrando antes e depois do texto público, e texto público no diálogo de banir. Sem prometer mural já ativo: ele chega na 114.03.
<!-- SECTION:PLAN:END -->
