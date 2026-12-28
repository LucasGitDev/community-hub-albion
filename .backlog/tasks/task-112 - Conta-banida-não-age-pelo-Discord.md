---
id: TASK-112
title: Conta banida não age pelo Discord
status: In Progress
assignee: []
created_date: '2026-12-28 16:06'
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
- [ ] #1 Conta banida é recusada em todo comando e botão do bot que muda estado ou mostra dado restrito, sem gravar nada
- [ ] #2 A recusa é uma mensagem só para quem clicou, dizendo que a conta está banida
- [ ] #3 A permissão do ator no bot é montada em um só lugar, que já confere o banimento, e um teste falha se um arquivo do bot montar a permissão por fora
- [ ] #4 Conta desbanida volta a agir sem reiniciar o servidor
- [ ] #5 Quem não está banido não percebe diferença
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
Centralizar a montagem do ator do bot com conferência de banimento, trocar todos os pontos de uso e provar cada um com teste.
<!-- SECTION:PLAN:END -->
