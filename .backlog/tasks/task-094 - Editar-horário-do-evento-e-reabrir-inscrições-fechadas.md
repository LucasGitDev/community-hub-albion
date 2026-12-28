---
id: TASK-094
title: Editar horário do evento e reabrir inscrições fechadas
status: In Progress
assignee: []
created_date: '2026-12-28 13:26'
updated_date: '2026-12-28 20:19'
labels: []
milestone: m-12
dependencies: []
references:
  - packages/shared/src/events.ts
  - apps/server/src/events/events-signups-close.service.ts
documentation:
  - doc-005
priority: medium
type: feature
ordinal: 1400
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME7 e ME8 no doc-005. Evento atrasa, e hoje só nome e descrição são editáveis. Inscrição fechada, na mão ou pelo horário, também não volta a abrir: o único caminho é cancelar e recriar, perdendo a lista.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 O caller muda o início e o fechamento das inscrições pelo painel com o evento em rascunho, aberto ou fechado
- [ ] #2 O fechamento automático obedece ao horário novo
- [ ] #3 O caller reabre inscrições fechadas antes do início, mantendo confirmados, espera e taxas pagas
- [ ] #4 Reabrir com horário de fechamento já passado exige um horário novo ou nenhum, para o evento não fechar de novo sozinho
- [ ] #5 Evento em andamento, finalizado, cancelado ou arquivado recusa as duas mudanças
- [ ] #6 O embed publicado mostra o horário novo e reativa os botões ao reabrir
- [ ] #7 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [ ] #8 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
Servidor: um serviço muda início e fechamento (rascunho, aberto, fechado) e reabre inscrições fechadas antes do início, com agendamento, embed e timeline. Painel: edição na Central ao lado de nome e descrição, e botão de reabrir. ME1, ME7 e ME8.
<!-- SECTION:PLAN:END -->
