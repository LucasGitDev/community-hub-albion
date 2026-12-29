---
id: TASK-118
title: 'Nick igual ao do jogo, com as maiúsculas certas'
status: In Progress
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 03:12'
labels: []
dependencies: []
documentation:
  - doc-005
priority: high
type: bug
ordinal: 21000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões NJ1 a NJ3 no doc-005. A busca no Albion ignora maiúsculas, mas o sistema guarda o que a pessoa digitou, então o apelido no servidor sai diferente do jogo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Registrar, trocar, editar pela staff ou importar um nick grava a grafia oficial quando a API do Albion acha o jogador
- [ ] #2 Com a API fora do ar, desligada ou sem achar, o nick digitado segue como antes, sem travar o registro
- [ ] #3 Quem já está cadastrado com grafia diferente é corrigido por uma passada diária e ao conferir no Albion, e o apelido no Discord acompanha
- [ ] #4 Só a grafia muda sozinha: nick com outras letras continua exigindo pedido e aprovação
- [ ] #5 Cada correção publica na timeline o nick anterior e o novo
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
