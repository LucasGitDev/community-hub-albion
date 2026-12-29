---
id: TASK-116
title: 'Ninguém aprova nem paga o próprio saque, exceto admin'
status: Done
assignee: []
created_date: '2026-12-29 00:04'
updated_date: '2026-12-29 00:57'
labels: []
dependencies: []
priority: high
ordinal: 19000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje quem é da staff pode aprovar e pagar o próprio saque, sem outra pessoa conferir. Decisão do usuário em 2026-12-28 (doc-005, série SS): outra pessoa da staff faz; admin é a exceção. A regra vive no servidor, dentro da transação, para valer no painel e em qualquer caminho futuro.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Staff que não é admin recebe recusa clara ao aprovar ou liquidar o próprio saque, e nada é lançado
- [x] #2 Admin continua podendo aprovar e pagar o próprio
- [x] #3 Staff que não é admin não abre para si um saque já pago no jogo
- [x] #4 Pedir, ver e recusar o próprio saque não muda
- [x] #5 Na fila, a staff vê por que não pode aprovar ou pagar o próprio, antes de clicar
- [x] #6 O papel é lido no momento da decisão, não o da sessão antiga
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
Regra única no repositório de saques, lida dentro da transação com o papel atual do ator, para aprovar, liquidar e abrir para si já pago. Recusa própria 403 com frase clara. Na fila, o item próprio explica por que aprovar e pagar estão desligados; recusar segue. Sem migration.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate completo em c889e41: 2444 testes, cobertura 88%, e2e 340 ok e 0 falhas, lint e typecheck limpos. PR #146 merged.
AC1, AC2, AC3, AC4 e AC6: testes de integração do banco e de HTTP no bloco 'ninguém aprova nem paga o próprio saque, exceto admin' (withdrawals.integration.test.ts e withdrawals.http.test.ts), com ledger e status conferidos após a recusa e papel trocado no meio da sessão. AC5: e2e/own-withdrawal.spec.ts em desktop e mobile, e capturas revisadas em 1440 e 390.
Skills: emil-design-eng e security-review. Revisão de UI e revisão de segurança independentes, sem achado crítico aberto. Regra do doc-005: SS7. Sem migration. Timeline: aprovar, pagar e abrir já publicavam; os testes provam que a recusa não publica.
Corrigido junto: 'Já paguei no jogo' continuava marcado ao trocar de membro no diálogo.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Staff não aprova, não paga e não abre já pago o próprio saque; admin é a exceção (SS7). A regra fica no banco, dentro da transação, com o papel lido na hora, e a API responde 403 com frase clara. Fila e diálogo explicam o motivo antes do clique. Verificado por testes de integração, HTTP e e2e, no gate completo do PR #146.
<!-- SECTION:FINAL_SUMMARY:END -->
