---
id: TASK-110
title: 'Página própria do evento, com botão no Discord'
status: In Progress
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 20:54'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/web/src/main.tsx
  - apps/server/src/domain/event-embed.ts
documentation:
  - doc-009
priority: high
type: feature
ordinal: 2500
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Nenhum evento tem endereço próprio: o link só leva à lista.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Cada evento tem um endereço que abre direto nele, com o que a pessoa pode ver
- [ ] #2 A mensagem do evento no Discord tem um botão que abre essa página
- [ ] #3 Quem não está logado entra e volta para o evento
- [ ] #4 Evento inexistente ou sem acesso mostra uma mensagem clara, sem revelar qual dos dois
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
1. Página /eventos/:id com as mesmas ações da lista. 2. Botão de link na mensagem do Discord. 3. Login volta para o evento. 4. Recusa única para inexistente e sem acesso.
<!-- SECTION:PLAN:END -->
