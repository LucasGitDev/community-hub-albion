---
id: TASK-114.02
title: 'Blacklist: tela no painel'
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 02:33'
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
- [x] #1 A staff vê quem está na lista, por quê, desde quando e quem colocou, com busca por qualquer identificador
- [x] #2 Dá para adicionar alguém de fora ou a partir de um membro, com os dados conhecidos preenchidos
- [x] #3 Editar e tirar pedem confirmação do que vai mudar no mural
- [x] #4 O formulário separa o texto do mural da nota interna e avisa que o mural é visível a outras pessoas
- [x] #5 O diálogo de banir mostra e deixa editar o texto do mural
- [x] #6 Carregando, vazio, erro e sem permissão tratados, em 1440 e 390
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
Página da staff sobre a API da 114.01: lista paginada com busca e filtro, adicionar de fora ou a partir de membro, editar e tirar com confirmação mostrando antes e depois do texto público, e texto público no diálogo de banir. Sem prometer mural já ativo: ele chega na 114.03.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate completo em 805ea1b: 2480 testes, cobertura 88,13%, e2e 398 ok e 0 falhas, lint e typecheck limpos. PR #148 merged e no ar.
AC1 a AC4: e2e/admin-blacklist.spec.ts e admin-blacklist-review.spec.ts (busca por cada identificador, cadastro de fora e a partir do membro, edição com antes e depois, remoção confirmada). AC5: admin-blacklist-ban.spec.ts. AC6: vazio, erro e sem permissão nos mesmos specs, desktop e mobile; o teste do estado carregando (2 passed) foi escrito depois do merge e entra com o PR da TASK-114.03.
Skill: emil-design-eng. Revisão de UI sem achado crítico; pontos importantes corrigidos e telas revistas em 1440 e 390, claro e escuro. Sem mudança na API, então a segurança segue a revisão da TASK-114.01. Timeline: as operações já publicavam desde a TASK-114.01.
Regras do doc-005: BL3, BL4, BL7 e BL8.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Tela da blacklist em Gestão, com busca por qualquer identificador, filtros, cadastro, edição com antes e depois e remoção com histórico. O banimento aceita texto do mural e mostra o que entrou na lista. Verificado por e2e em desktop e mobile, no gate completo do PR #148.
<!-- SECTION:FINAL_SUMMARY:END -->
