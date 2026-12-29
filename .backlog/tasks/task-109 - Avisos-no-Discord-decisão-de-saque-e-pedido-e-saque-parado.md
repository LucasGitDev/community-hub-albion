---
id: TASK-109
title: 'Avisos no Discord: decisão de saque e pedido, e saque parado'
status: In Progress
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 16:06'
labels: []
milestone: m-12
dependencies:
  - TASK-102
documentation:
  - doc-005
priority: medium
type: feature
ordinal: 2400
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O usuário decidiu em 2026-12-28 que notificação é pelo Discord; central de notificações no painel fica fora. Hoje o membro não é avisado quando o saque ou o pedido da loja é decidido, e saque esquecido não avisa ninguém. Falta definir com o usuário o prazo do saque parado e se a convocação para a call respeita o desligamento.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 O membro recebe mensagem privada quando o saque é aprovado, recusado ou pago e quando o pedido da loja muda de situação
- [ ] #2 O membro consegue desligar os avisos privados
- [ ] #3 Mensagem privada bloqueada ou Discord fora do ar não atrapalha a operação
- [ ] #4 Saque pendente além do prazo avisa a staff uma vez no canal dela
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
1. Porta de aviso ao membro, chamada depois do commit, que nunca atrasa a operação. 2. DM em cada decisão de saque e pedido da loja. 3. Preferência em Meu perfil para desligar; convocação e boas-vindas continuam. 4. Aviso à staff de saque pendente há mais de 24 h, uma vez por saque.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementada e revisada; gate em andamento.
<!-- SECTION:NOTES:END -->
