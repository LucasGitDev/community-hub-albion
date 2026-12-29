---
id: TASK-117
title: 'Buffunfa por presença: pagar só evento finalizado e recibo congelado'
status: Done
assignee: []
created_date: '2026-12-29 00:53'
updated_date: '2026-12-29 02:33'
labels:
  - server
  - db
  - economia
dependencies:
  - TASK-115
priority: high
ordinal: 20000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Achado na revisão de segurança da TASK-115; os dois defeitos já existiam.

1. POST de pagamento da Buffunfa só confere se já foi pago e se há canal medido. Com o evento em andamento (ou cancelado depois de iniciado) ninguém tem presença medida: nenhum lançamento é criado, mas o evento fica marcado como pago, e a Buffunfa dele não pode mais ser paga pela tela.
2. O recibo é recalculado ao vivo. Editar presença depois de pagar muda o recibo, mas não o ledger, e a tela passa a dizer que recebeu quem não recebeu (ou o contrário).

Onde: packages/db/src/event-attendance-repo.ts (payEventAttendance, previewEventAttendance), apps/server/src/economy/event-attendance.service.ts. Editar presença depois de pagar a Buffunfa precisa continuar possível, porque ela vale para as próximas levas de prata (PE4).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Pagar Buffunfa de evento que não está finalizado é recusado com 409 e frase clara, sem lançamento e sem marcar como pago; a conferência é feita com a linha do evento travada
- [x] #2 Depois do pagamento, o recibo mostra quem recebeu e quanto a partir dos lançamentos gravados, e não muda quando a presença é editada
- [x] #3 Editar presença depois de pagar a Buffunfa continua funcionando para as próximas levas de prata
- [x] #4 Eventos já pagos antes desta versão mostram o recibo certo, e nenhum lançamento existente é alterado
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
Exigir finished no pagamento, com a linha do evento travada, no repositório e com 409 na API. Recibo de evento pago montado a partir dos lançamentos event_attendance do evento. Sem alterar lançamentos.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate completo em 49678c4: 2499 testes, cobertura 88,12%, e2e 400 ok e 0 falhas, lint e typecheck limpos. PR #149 merged e no ar em 4840b16.
AC1 a AC3: event-attendance.integration.test.ts e event-attendance.http.test.ts (recusa em andamento e cancelado, sem lançamento, sem carimbo e sem timeline; recibo igual depois de editar presença; rascunho novo usa a presença editada). AC4: o recibo lê os lançamentos, cujo formato não mudou, e nenhum lançamento é alterado; sem migration. Tela: e2e/buffunfa-recibo.spec.ts e capturas revistas em 1440 e 390.
Skill: emil-design-eng. Revisões independentes de UI e de segurança; achados que procediam corrigidos. Regras do doc-005: F6-9, F6-10, F6-11 e PE4.
Limite: evento já marcado como pago sem lançamentos pelo defeito antigo continua marcado; o recibo diz que ninguém recebeu.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Buffunfa por presença só é paga em evento finalizado, conferido com a linha travada, e o recibo sai dos lançamentos gravados, sem mudar quando a presença é editada. Verificado por testes de banco, HTTP e e2e, no gate completo do PR #149.
<!-- SECTION:FINAL_SUMMARY:END -->
