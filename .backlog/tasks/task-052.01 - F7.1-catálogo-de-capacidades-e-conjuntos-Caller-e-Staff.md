---
id: TASK-052.01
title: 'F7.1: catálogo de capacidades e conjuntos Caller e Staff'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:33'
updated_date: '2026-12-28 13:52'
labels: []
milestone: m-7
dependencies: []
references:
  - packages/shared/src/permissions.ts
  - packages/shared/src/shop.ts
  - apps/server/src/economy/loot-split.controller.ts
documentation:
  - doc-005
parent_task_id: TASK-052
priority: high
type: feature
ordinal: 15000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Base da F7 (PF2, PF3, PF5, PF6 e PF10 no doc-005). As regras de caller e staff estão escritas em bloco dentro da função que monta as permissões. Elas passam a ser uma lista de capacidades com nome, rótulo e frase de ajuda, e Caller e Staff passam a ser apenas dois conjuntos dessa lista.

Nesta parte ninguém percebe diferença: os papéis continuam no banco e são traduzidos para o conjunto equivalente.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Existe uma lista única de capacidades, cada uma com nome dominio:acao, rótulo e frase do que libera em PT-BR, agrupada por área
- [x] #2 Um teste compara, para toda ação e todo recurso, com e sem ser o dono, o que membro, caller, staff, caller com staff e admin podiam antes e podem agora, sem nenhuma diferença
- [x] #3 Capacidade desconhecida não concede nada e não derruba a leitura das demais
- [x] #4 Quem só conduz os próprios eventos não consegue agir no evento de outra pessoa
- [x] #5 Aprovar, recusar, pagar e abrir saque para outro são capacidades separadas; ver e editar membro também
- [x] #6 Marcar split como pago no jogo é capacidade própria, presente nos dois conjuntos, e sem ela a API recusa a marcação
- [x] #7 Nenhuma capacidade libera conceder permissão ou papel
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [x] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate completo em eaa65a9: lint 0, race 0, typecheck ok, cobertura de branch 87,64%, e2e 160 ok/0 falha/0 flaky, imagem ok, 0 vulnerabilidades altas; aviso de 10 itens antigos de código morto.
Skills: emil-design-eng e security-review (sem achado alto ou médio). ui-reviewer: um crítico corrigido em eaa65a9.
DoD 4 sem marcar: o diálogo de quem não pode marcar pago no jogo foi conferido por screenshot em 1440 e 390, mas não tem e2e, porque nenhum papel atual chega a ele; cobrir na TASK-052.03. DoD 7 não se aplica: nenhuma operação nova.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Regras de caller e staff viraram catálogo de 18 capacidades em packages/shared/src/capabilities.ts, com os dois papéis como conjuntos. Teste de equivalência prova que ninguém ganhou nem perdeu acesso. Marcar pago no jogo tem permissão própria. PR #128.
<!-- SECTION:FINAL_SUMMARY:END -->
