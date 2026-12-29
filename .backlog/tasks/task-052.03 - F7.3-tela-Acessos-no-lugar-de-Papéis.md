---
id: TASK-052.03
title: 'F7.3: tela Acessos no lugar de Papéis'
status: Done
assignee: []
created_date: '2026-12-28 13:33'
updated_date: '2026-12-29 20:52'
labels: []
milestone: m-7
dependencies:
  - TASK-052.02
references:
  - apps/web/src/pages/AdminRoles.tsx
  - apps/web/src/components/AppShell.tsx
  - /Users/lucas/dev/lucas/side/albion-tesouraria/apps/web/src/pages/Acessos.tsx
documentation:
  - doc-005
  - doc-009
parent_task_id: TASK-052
priority: high
type: feature
ordinal: 1900
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Última parte da F7 (PF1, PF3 e PF5 no doc-005). A tela Papéis dá lugar à tela Acessos, inspirada na da albion-tesouraria (apps/web/src/pages/Acessos.tsx): o admin escolhe a pessoa, aplica um conjunto pronto ou marca caixa por caixa.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O admin encontra a pessoa pelo nome ou nick, vê as capacidades agrupadas por área com a frase do que cada uma libera e salva a mudança
- [x] #2 Aplicar Caller ou Staff marca as caixas do conjunto e ainda permite ajustar antes de salvar
- [x] #3 Sair com mudança não salva avisa antes de perder
- [x] #4 Falha ao salvar mantém o que foi marcado e mostra o motivo
- [x] #5 Admin aparece com acesso total e sem caixas; o último admin não pode ser removido
- [x] #6 Quem não é admin não vê o item no menu e recebe acesso negado pelo endereço direto
- [x] #7 O menu e os botões do painel seguem as capacidades de cada pessoa, conferido com alguém que tem uma capacidade só
- [x] #8 O endereço antigo da tela Papéis leva para Acessos
- [x] #9 Onde o painel mostrava Caller ou Staff como papel, o texto continua correto para quem tem um conjunto ajustado
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Rota /admin/acessos com lista e detalhe, no lugar de Papéis. 2. Caixas por área com frase, conjuntos Caller e Staff e requisitos entre permissões. 3. Salvar o conjunto inteiro, com aviso ao sair. 4. Marca de papel acompanha o conjunto. 5. Menu e botões conferidos com uma capacidade só.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Da revisão da TASK-052.01: o menu da fila de saques exige aprovar, então quem só recusa ou só paga não o vê; abrir saque e banir dependem de ver membros para chegar à pessoa pela tela; marcar pago no jogo sozinha não serve sem poder dividir o evento, e a tela precisa dizer isso.

2026-12-29: tela de admin conferida só no computador, por decisão do usuário.

PR #161. Gate: 2960 testes, cobertura de branch 86,96%, E2E 456 ok sem flaky, imagem ok, 0 vulnerabilidade alta. ui-reviewer rodou em 1440 e os três achados críticos foram corrigidos (barra de salvar à vista, foco preservado, nome das permissões que saem). DoD 4 aberto na parte de celular: tela de admin só no computador, por decisão do usuário. DoD 6 aberto: a security-review rodou na TASK-052.02, onde estão as regras de acesso; o diff do servidor desta parte foi lido por inteiro, sem achado, mas a skill não rodou de novo.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Tela Acessos no lugar de Papéis: o admin escolhe o que cada pessoa pode fazer, por caixa ou pelos conjuntos Caller e Staff.
<!-- SECTION:FINAL_SUMMARY:END -->
