---
id: TASK-092
title: 'Adicionar, renomear e remover roles de um evento já criado'
status: In Progress
assignee: []
created_date: '2026-12-28 13:25'
updated_date: '2026-12-29 12:58'
labels: []
milestone: m-12
dependencies:
  - TASK-091
references:
  - packages/db/src/schema.ts
  - apps/server/src/domain/event-embed.ts
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1600
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME6 e ME8 no doc-005. A composição muda na hora, e hoje as roles do evento ficam congeladas no que o template tinha na criação. A mudança vale só para aquele evento; o template não muda.

Atenção: a inscrição referencia a role do evento com exclusão em cascata, então apagar a linha levaria junto o histórico de inscrições canceladas.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 O caller adiciona ao evento uma role do catálogo ou com nome livre, com vagas e prêmio, em rascunho, aberto, fechado ou em andamento
- [ ] #2 O caller renomeia uma role do evento sem perder inscritos, e o nome novo aparece no painel e no embed
- [ ] #3 Remover role com inscrição ativa é recusado com uma mensagem que diz quantas pessoas precisam ser movidas
- [ ] #4 Remover uma role não apaga o histórico de inscrições canceladas dela
- [ ] #5 Nome repetido no mesmo evento e quantidade acima do limite de botões do embed são recusados com mensagem clara
- [ ] #6 O template de origem e os outros eventos não mudam
- [ ] #7 O embed publicado reflete as roles novas, e o botão de uma role removida responde com mensagem clara
- [ ] #8 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [ ] #9 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
1. removed_at em event_role_slots no lugar de apagar, com índice de nome só entre as vivas. 2. Adicionar, renomear e remover no serviço de eventos, com a linha do evento travada; remover recusa com inscrição ativa. 3. Timeline e embed refeitos depois do commit; botão de role removida responde com frase clara. 4. Diálogos na Central, com e2e em desktop e celular.
<!-- SECTION:PLAN:END -->
