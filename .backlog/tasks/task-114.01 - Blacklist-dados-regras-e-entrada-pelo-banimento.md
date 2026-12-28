---
id: TASK-114.01
title: 'Blacklist: dados, regras e entrada pelo banimento'
status: In Progress
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-28 23:29'
labels: []
milestone: m-12
dependencies: []
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1330
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL2, BL3, BL4, BL7 e BL8. Banco, serviço e API, sem tela. Modelo na tesouraria: packages/shared/src/blacklist.ts e migration 0059.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Staff e admin adicionam, editam e tiram uma entrada com um ou mais identificadores; os outros recebem 403
- [ ] #2 O mesmo identificador não fica em duas entradas ativas, e a recusa diz em qual já está
- [ ] #3 Banir cria a entrada na mesma operação ou completa a que já existe; desbanir tira só a criada pelo banimento
- [ ] #4 Quem já estava banido entra na lista ao atualizar, uma vez só
- [ ] #5 A busca por coincidência segue BL4, inclusive o veto por id divergente
- [ ] #6 Tirar guarda quem tirou e quando, e a pessoa pode voltar à lista
- [ ] #7 Cada mudança publica na timeline sem a nota interna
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
Tabelas de entrada e identificadores com unicidade só entre ativas, regra de coincidência portada da tesouraria (BL4), serviço único usado pelas rotas e pelo banimento, dentro da mesma transação. Entrada de quem já estava banido pela própria migration, sem falhar em conflito. Sem tela (114.02), mural (114.03) nem aviso (114.04), mas com o gancho para eles.
<!-- SECTION:PLAN:END -->
