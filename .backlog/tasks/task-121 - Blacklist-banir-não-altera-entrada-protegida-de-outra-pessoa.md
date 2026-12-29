---
id: TASK-121
title: 'Blacklist: banir não altera entrada protegida de outra pessoa'
status: To Do
assignee: []
created_date: '2026-12-29 15:47'
labels:
  - blacklist
  - api
dependencies:
  - TASK-052.02
references:
  - packages/db/src/blacklist-repo.ts
priority: medium
ordinal: 24000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Ao banir, a entrada da blacklist que casa com a pessoa é completada. Quando o casamento é só por nick e a entrada pertence a alguém da staff ou a um admin, a edição e a remoção exigem admin, mas o banimento não aplica essa regra: acrescenta o motivo na nota interna e pode acrescentar identificadores. O comportamento é anterior à TASK-052.02 e apareceu na revisão de segurança dela. Nada é apagado e a resposta não mostra o conteúdo a quem não tem a permissão da blacklist.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Banir por quem não é admin não muda uma entrada vinculada a outra pessoa que seja alvo protegido
- [ ] #2 O banimento acontece do mesmo jeito, e a pessoa banida fica registrada na blacklist em entrada própria, com o que ficou de fora anotado
- [ ] #3 Admin continua completando a entrada como hoje
- [ ] #4 Teste no banco cobre nick em coincidência com entrada protegida, por admin e por quem não é admin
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
