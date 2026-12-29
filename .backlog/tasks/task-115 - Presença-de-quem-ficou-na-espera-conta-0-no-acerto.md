---
id: TASK-115
title: Presença de quem ficou na espera conta 0% no acerto
status: Done
assignee: []
created_date: '2026-12-28 19:34'
updated_date: '2026-12-29 01:03'
labels: []
dependencies:
  - TASK-093
ordinal: 18000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje quem estava na lista de espera quando o evento começou e ficou na call conta presença inteira no acerto, mesmo com a taxa devolvida e sem vaga. Quem é aceito no meio (TASK-093) conta só a partir do aceite, então os dois casos ficam incoerentes. Proposta: tratar como quem apareceu sem inscrição, que entra com 0% e o caller sobe na mão. Comportamento atual já está em produção e a mudança depende de confirmação do usuário (pergunta feita em 2026-12-28); não executar antes dela.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Quem está na espera e nunca foi aceito aparece no acerto com 0%, e o caller pode aumentar
- [x] #2 Confirmado e aceito no meio não mudam
- [x] #3 Split já criado não muda de valor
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
Na prévia do acerto, quem está na espera e nunca foi aceito nasce com 0% e editável. Regra única no servidor. Split já criado não muda. Teste de banco, HTTP e e2e.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Usuário confirmou em 2026-12-28: executar. Decisão registrada no doc-005 (ME9).

Desenho (2026-12-28): o recibo de Buffunfa e o rascunho do split recalculam a presença a cada leitura, então a regra nova não pode valer para trás. Coluna em events marca os eventos já finalizados na migration, que seguem a regra antiga. Efeito esperado: quem ficou na espera também não recebe a Buffunfa de comparecimento, porque ela usa a mesma presença (PE5); o caller pode subir na mão.

Gate completo em a4e9045: 2463 testes, cobertura 88,14%, e2e 342 ok e 0 falhas, lint e typecheck limpos. PR #147 merged.
AC1: e2e/waitlist-presence.spec.ts em desktop e mobile (0%, selo, dica e edição do caller) e teste HTTP. AC2 e AC3: waitlist-presence.integration.test.ts no banco; desligar a regra faz 4 dos 8 testes falharem.
Migration 0037: coluna events.waitlist_presence_counts; eventos já finalizados ficam com a regra antiga. Nenhum lançamento é alterado.
Skill: emil-design-eng. Revisão de UI e revisão independente de segurança sem achado crítico; dois defeitos antigos viraram a TASK-117. Regra do doc-005: ME9. Timeline: a task não cria operação nova que muda estado.
Limite: depois que o split é criado o selo não aparece, porque a linha não guarda a informação.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Quem ficou na espera e não foi aceito conta 0% no loot split e na Buffunfa, com selo e explicação na tela; a edição do caller sempre vence (ME9). Eventos já finalizados mantêm a conta antiga (migration 0037). Verificado por testes de banco, HTTP e e2e, no gate completo do PR #147.
<!-- SECTION:FINAL_SUMMARY:END -->
