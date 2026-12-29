---
id: TASK-106
title: Falha ao dar cargo ou apelido aparece para a staff
status: Done
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-29 00:26'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/bot/discord-member-sync.service.ts
documentation:
  - doc-005
priority: high
type: bug
ordinal: 1700
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Quando a staff aprova um pedido de nick e o Discord recusa o cargo ou o apelido, só o log do servidor sabe: a aprovação parece ter dado certo e o membro fica sem cargo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A staff vê no painel e na timeline que o cargo ou o apelido falhou, de quem e por quê, em linguagem clara
- [x] #2 Dá para tentar de novo sem aprovar outra vez
- [x] #3 Falha do Discord não desfaz a aprovação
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
Falha guardada por pessoa e por ação (apelido, cargo), criada quando o Discord recusa e apagada quando dá certo. Timeline depois da tentativa. A tela de pedidos de nick mostra quem ficou sem cargo ou apelido, o motivo em linguagem clara e Tentar de novo, que reaplica pelo mesmo serviço sem decidir outra vez. Banido não recebe cargo. Sem repetição automática.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em 574d063: lint 0, race 0, typecheck ok, 2339 testes, cobertura de branch 87,83%, e2e 291 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: staff-members.spec.ts em desktop e mobile, testes de serviço, repositório e timeline com FakeTimelinePublisher. Skill: emil-design-eng. ui-reviewer sem crítico; achados relevantes corrigidos; ficaram de fora skeleton de carregamento, recolher a lista no celular e renomear o card Pendentes. Segurança: rota exige aprovar nick, mesma origem, e confere banimento; lida por mim no diff, sem revisão separada (não toca prata nem login). Não testado no Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Falha de apelido ou cargo na aprovação aparece no painel e na timeline, com nova tentativa sem aprovar de novo. PR #143.
<!-- SECTION:FINAL_SUMMARY:END -->
