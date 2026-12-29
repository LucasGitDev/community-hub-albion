---
id: TASK-119
title: Copiar comandos do jogo com o nick do jogador
status: In Progress
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 03:18'
labels: []
dependencies: []
documentation:
  - doc-005
priority: high
type: feature
ordinal: 22000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisão NJ4 no doc-005. O caller digita /invite para cada inscrito na hora de montar o grupo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Na Central de eventos, cada inscrito com nick aprovado tem um botão que copia /invite Nick com a grafia do jogo
- [ ] #2 Depois de copiar, a linha mostra que aquele jogador já foi copiado, para o caller seguir a lista sem se perder
- [ ] #3 Também dá para copiar só o nick
- [ ] #4 Quem não tem nick aprovado mostra o motivo em vez de copiar um nome errado
- [ ] #5 Se o navegador recusar a cópia, a tela avisa e mostra o texto para copiar à mão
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
