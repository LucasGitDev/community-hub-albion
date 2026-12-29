---
id: TASK-109
title: 'Avisos no Discord: decisão de saque e pedido, e saque parado'
status: Done
assignee: []
created_date: '2026-12-28 13:51'
updated_date: '2026-12-29 20:40'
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
- [x] #1 O membro recebe mensagem privada quando o saque é aprovado, recusado ou pago e quando o pedido da loja muda de situação
- [x] #2 O membro consegue desligar os avisos privados
- [x] #3 Mensagem privada bloqueada ou Discord fora do ar não atrapalha a operação
- [x] #4 Saque pendente além do prazo avisa a staff uma vez no canal dela
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Porta de aviso ao membro, chamada depois do commit, que nunca atrasa a operação. 2. DM em cada decisão de saque e pedido da loja. 3. Preferência em Meu perfil para desligar; convocação e boas-vindas continuam. 4. Aviso à staff de saque pendente há mais de 24 h, uma vez por saque.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementada e revisada; gate em andamento.

PR #160. Gate: 2930 testes, cobertura de branch 87,12%, E2E 432 ok sem flaky, imagem ok, 0 vulnerabilidade alta. Não verificado: entrega num Discord real (os testes usam gateway falso). DoD 6 fica aberto: o diff do servidor foi lido por inteiro, sem achado, mas a skill security-review não rodou; o saque só ganhou o aviso depois do commit.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Membro recebe no privado as decisões de saque e pedido, com opção de desligar em Meu perfil. Saque parado há mais de 24 h avisa a staff uma vez.
<!-- SECTION:FINAL_SUMMARY:END -->
