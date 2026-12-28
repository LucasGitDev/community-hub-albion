---
id: TASK-112
title: Conta banida não age pelo Discord
status: Done
assignee: []
created_date: '2026-12-28 16:06'
updated_date: '2026-12-28 16:40'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/bot
  - apps/server/src/auth/authorize.ts
documentation:
  - doc-005
priority: high
type: bug
ordinal: 17000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Banir encerra as sessões e bloqueia o painel, mas os papéis continuam no banco. Os comandos e botões do bot montam a permissão a partir dos papéis sem conferir o banimento; só o botão de inscrição confere. Um caller ou staff banido que continue no servidor do Discord ainda consegue agir pelo bot, inclusive aceitar pessoas com cobrança de taxa e aprovar nick. Achado da revisão de segurança da TASK-093, conferido no código.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Conta banida é recusada em todo comando e botão do bot que muda estado ou mostra dado restrito, sem gravar nada
- [x] #2 A recusa é uma mensagem só para quem clicou, dizendo que a conta está banida
- [x] #3 A permissão do ator no bot é montada em um só lugar, que já confere o banimento, e um teste falha se um arquivo do bot montar a permissão por fora
- [x] #4 Conta desbanida volta a agir sem reiniciar o servidor
- [x] #5 Quem não está banido não percebe diferença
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
Centralizar a montagem do ator do bot com conferência de banimento, trocar todos os pontos de uso e provar cada um com teste.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em 1097f9a: lint 0, race 0, typecheck ok, 1884 testes, cobertura de branch 87,81%, e2e 176 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: AC1, AC2, AC4 e AC5 em bot/banned-actor.test.ts (24 casos, 19 falhavam antes); AC3 em bot/bot-authorization.architecture.test.ts; falha do banco recusa em auth/bot-actor.test.ts. DoD 3 e 4 não se aplicam: sem UI. DoD 6: a task nasceu da revisão de segurança da TASK-093, e o diff foi revisado pelo orquestrador; não houve segunda revisão independente. DoD 7: nenhuma operação nova; a recusa não publica nada, com teste. Limites: um banimento gravado entre a conferência e a escrita ainda deixa passar aquele clique; o teste de arquitetura olha só a chamada direta de defineAbilityFor. Não testado em servidor real do Discord.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Banido é recusado em todo comando e botão do bot, por uma função única que confere o banimento a cada clique. PR #136.
<!-- SECTION:FINAL_SUMMARY:END -->
