---
id: TASK-094
title: Editar horário do evento e reabrir inscrições fechadas
status: Done
assignee: []
created_date: '2026-12-28 13:26'
updated_date: '2026-12-29 00:34'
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
- [x] #1 O caller muda o início e o fechamento das inscrições pelo painel com o evento em rascunho, aberto ou fechado
- [x] #2 O fechamento automático obedece ao horário novo
- [x] #3 O caller reabre inscrições fechadas antes do início, mantendo confirmados, espera e taxas pagas
- [x] #4 Reabrir com horário de fechamento já passado exige um horário novo ou nenhum, para o evento não fechar de novo sozinho
- [x] #5 Evento em andamento, finalizado, cancelado ou arquivado recusa as duas mudanças
- [x] #6 O embed publicado mostra o horário novo e reativa os botões ao reabrir
- [x] #7 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [x] #8 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
Servidor: um serviço muda início e fechamento (rascunho, aberto, fechado) e reabre inscrições fechadas antes do início, com agendamento, embed e timeline. Painel: edição na Central ao lado de nome e descrição, e botão de reabrir. ME1, ME7 e ME8.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em cb817e7: lint 0, race 0, typecheck ok, 2421 testes, cobertura de branch 87,84%, e2e 330 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: testes de repositório, HTTP por papel, embed e timeline no servidor; event-schedule.spec.ts em desktop e mobile. Skill: emil-design-eng. ui-reviewer apontou data incompleta como crítico: reproduzida, nada chegava ao servidor porque o navegador barrava o envio, mas a tela não explicava; corrigida com e2e de teclado. A taxa não é cobrada nem devolvida ao reabrir. Não testado no Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Caller e staff mudam o horário e reabrem inscrições antes do início, com embed e timeline atualizados. PR #144.
<!-- SECTION:FINAL_SUMMARY:END -->
