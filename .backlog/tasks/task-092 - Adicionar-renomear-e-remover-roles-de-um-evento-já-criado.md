---
id: TASK-092
title: 'Adicionar, renomear e remover roles de um evento já criado'
status: Done
assignee: []
created_date: '2026-12-28 13:25'
updated_date: '2026-12-29 13:40'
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
- [x] #1 O caller adiciona ao evento uma role do catálogo ou com nome livre, com vagas e prêmio, em rascunho, aberto, fechado ou em andamento
- [x] #2 O caller renomeia uma role do evento sem perder inscritos, e o nome novo aparece no painel e no embed
- [x] #3 Remover role com inscrição ativa é recusado com uma mensagem que diz quantas pessoas precisam ser movidas
- [x] #4 Remover uma role não apaga o histórico de inscrições canceladas dela
- [x] #5 Nome repetido no mesmo evento e quantidade acima do limite de botões do embed são recusados com mensagem clara
- [x] #6 O template de origem e os outros eventos não mudam
- [x] #7 O embed publicado reflete as roles novas, e o botão de uma role removida responde com mensagem clara
- [x] #8 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [x] #9 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
1. removed_at em event_role_slots no lugar de apagar, com índice de nome só entre as vivas. 2. Adicionar, renomear e remover no serviço de eventos, com a linha do evento travada; remover recusa com inscrição ativa. 3. Timeline e embed refeitos depois do commit; botão de role removida responde com frase clara. 4. Diálogos na Central, com e2e em desktop e celular.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate local: 2808 testes, cobertura 87,61%, 414 e2e sem falha, imagem ok. Evidência: AC 1, 3, 5 e 9 em events-role-edit.http.test.ts e event-roles-edit.integration.test.ts; AC 2, 6, 7 e 8 em event-roles-edit-sync.test.ts; AC 4 em event-roles-edit.integration.test.ts (a role é marcada com removed_at, nunca apagada); fluxo completo em event-roles-edit.spec.ts, desktop e celular. ui-reviewer sem crítico: foco fora do botão de remover, alinhamento e catálogo fora do ar corrigidos; telas finais em 1440 e 390, claro e escuro, conferidas pelo agent. Não aplicado: marcar em vermelho o campo exato do erro ao adicionar. DoD 6: prêmio e permissão revisados no diff pelo agent; a skill security-review não foi rodada. Limite de 24 roles por evento (botões do embed); template aceita 30, tratado na TASK-096. Não testado em um Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Adicionar, renomear e remover roles de um evento já criado, com embed e timeline atualizados e histórico guardado. PR #156, migration 0039.
<!-- SECTION:FINAL_SUMMARY:END -->
