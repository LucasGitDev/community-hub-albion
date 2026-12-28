---
id: TASK-095
title: 'Editar nome, descrição ou taxa do evento não atualiza a mensagem no Discord'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:30'
updated_date: '2026-12-28 14:04'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/events/events.service.ts
  - apps/server/src/bot/event-embed.service.ts
  - apps/server/src/domain/event-embed.ts
documentation:
  - doc-005
priority: high
type: bug
ordinal: 9000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O embed de inscrição mostra nome, descrição e taxa de entrada, mas só é refeito quando alguém se inscreve ou o evento muda de estado. Quem edita um desses campos no painel com o evento já publicado deixa a mensagem velha no canal, e o jogador pode clicar para se inscrever lendo uma taxa e pagar outra.

As duas edições também não publicam nada na timeline, ao contrário do que a T14 e a ME8 pedem para operação que muda estado.

As tasks de maleabilidade do evento (090, 091, 092 e 094) também precisam refazer o embed depois de uma edição; convém esta entrar antes.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Mudar nome, descrição ou taxa no painel atualiza a mensagem original já publicada, sem depender de nova inscrição
- [x] #2 Cópias republicadas em outros canais (TASK-062) também são atualizadas
- [x] #3 Evento ainda não publicado, ou mensagem apagada no Discord, não quebra a edição
- [x] #4 Falha do Discord ao atualizar não desfaz nem recusa a edição já gravada
- [x] #5 Cada mudança publica na timeline ator, evento, valor anterior e valor novo; salvar sem mudar nada não publica
- [x] #6 Quem se inscreve por um botão depois da mudança de taxa vê na resposta do bot o valor realmente cobrado
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em 6f5e1e3: lint 0, race 0, typecheck ok, cobertura de branch 87,73%, e2e 160 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. AC1 a AC4 e AC6: event-edit-sync.test.ts (14 testes, Discord simulado). AC5: mesmo arquivo e events.http.test.ts. DoD 3: nenhuma skill de UI se aplica, sem mudança de tela. DoD 4 e 6 sem marcar: não se aplicam (sem UI; não toca auth, ledger, prata nem saque). Não verificado em um servidor real do Discord.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Editar nome, descrição ou taxa de entrada atualiza a mensagem original e as cópias no Discord e publica antes e depois na timeline, um registro por campo. Falha do Discord não desfaz a edição. onEventEdited fica disponível para as tasks 090 a 094. PR #129.
<!-- SECTION:FINAL_SUMMARY:END -->
