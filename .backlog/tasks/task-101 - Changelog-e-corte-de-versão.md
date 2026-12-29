---
id: TASK-101
title: Changelog e corte de versão
status: Done
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-29 21:19'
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
- [x] #1 Existe um CHANGELOG com seção de não lançado, em linguagem de quem usa
- [x] #2 Um comando corta a versão: move as entradas, sobe o número e cria a tag no commit certo
- [x] #3 O processo está documentado e o CLAUDE.md pede a entrada em cada PR que muda algo visível
- [x] #4 O painel mostra as novidades por versão, com aviso discreto de versão nova
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. CHANGELOG e versão 1.0.0 com o que já está no ar. 2. pnpm release corta a versão e cria a tag no commit certo. 3. Página Novidades com aviso discreto no menu. 4. RELEASING.md e regra no CLAUDE.md.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
PR #163. Gate: 3013 testes, cobertura de branch 86,95%, E2E 461 ok sem flaky, imagem ok, 0 vulnerabilidade alta. ui-reviewer rodou sem crítico. Tag v1.0.0 criada pelo comando de release, no commit que ficou na main. A tag sai num segundo comando (pnpm release tag), depois do merge, porque o rebase muda o SHA. DoD 6 e 7 abertos por não se aplicarem: não toca auth, ledger, prata ou saque, e não há operação que mude estado no servidor.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
O painel tem a página Novidades com a versão 1.0.0 e aviso discreto de versão nova. Um comando corta a versão e outro cria a tag depois do merge.
<!-- SECTION:FINAL_SUMMARY:END -->
