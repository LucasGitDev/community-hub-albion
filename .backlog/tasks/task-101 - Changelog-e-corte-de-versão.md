---
id: TASK-101
title: Changelog e corte de versão
status: In Progress
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-29 20:31'
labels: []
milestone: m-12
dependencies:
  - TASK-100
documentation:
  - doc-007
priority: high
type: chore
ordinal: 2600
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Segunda parte do processo de deploy da albion-tesouraria: CHANGELOG.md com seção do que ainda não saiu, versão semântica, tag no commit publicado e página de novidades no painel. Serve para saber o que mudou em cada versão, inclusive para os membros.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Existe um CHANGELOG com seção de não lançado, em linguagem de quem usa
- [ ] #2 Um comando corta a versão: move as entradas, sobe o número e cria a tag no commit certo
- [ ] #3 O processo está documentado e o CLAUDE.md pede a entrada em cada PR que muda algo visível
- [ ] #4 O painel mostra as novidades por versão, com aviso discreto de versão nova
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
1. CHANGELOG e versão 1.0.0 com o que já está no ar. 2. pnpm release corta a versão e cria a tag no commit certo. 3. Página Novidades com aviso discreto no menu. 4. RELEASING.md e regra no CLAUDE.md.
<!-- SECTION:PLAN:END -->
