---
id: TASK-097
title: >-
  Split confirmado: ver quem recebeu e desfazer o pago no jogo marcado por
  engano
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:34'
updated_date: '2026-12-28 14:16'
labels: []
milestone: m-12
dependencies: []
references:
  - packages/db/src/loot-split-repo.ts
  - apps/web/src/components/EventSettlement.tsx
  - apps/server/src/economy/loot-split.controller.ts
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Relato do usuário em 2026-12-28, depois de rodar um evento real: confirmou o split com todos marcados como pagos no jogo, por engano, e não achou onde ver quem recebeu nem como corrigir.

A confirmação já nasce com todos marcados (SP2). A leva confirmada mostra o valor de cada um, mas não diz quem foi marcado como pago nem quem ficou com saldo, e não há caminho no painel para desfazer. Para quem não recebeu no jogo, o saldo ficou zerado e a pessoa não consegue pedir saque.

Proposta do agent, a rever se o usuário discordar: só staff e admin desfazem, porque desfazer cria prata sacável. A SP4 continua: ninguém marca como pago depois da confirmação. O ledger não é editado; desfazer é um estorno do débito.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A leva confirmada mostra, por pessoa, se o valor foi pago no jogo ou ficou na carteira, com quem marcou e quando, e os totais de cada grupo
- [x] #2 Staff e admin desfazem o pago no jogo de uma, várias ou todas as pessoas da leva, com motivo obrigatório
- [x] #3 Desfazer devolve à carteira exatamente o valor daquela pessoa naquela leva, por estorno, sem editar nem apagar lançamento
- [x] #4 Desfazer duas vezes, ou duas pessoas desfazendo ao mesmo tempo, credita uma vez só
- [x] #5 Depois de desfazer, a pessoa consegue pedir saque desse valor, e o saque desfeito não aparece mais como pago no histórico dela
- [x] #6 Taxa e sobra do caller também podem ser desfeitas
- [x] #7 Funciona em leva confirmada antes desta mudança, também com o evento arquivado
- [x] #8 Caller sem ser staff e membro recebem 403; o caller continua vendo quem recebeu no próprio evento
- [x] #9 A tela de confirmação deixa claro quantas pessoas e quanta prata serão registradas como já pagas, e permite desmarcar todas de uma vez
- [x] #10 Cada desfazer publica na timeline quem fez, a pessoa, o valor e o motivo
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

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Caso real do evento de 2026-12-27, informado pelo usuário em 2026-12-28. Receberam no jogo: kyng, kuro, ryuji, LOOKSAN, TUNICO, tELES. Faltam: maniaco, orunath, jaumb, tulio. Depois do deploy, a staff desfaz o pago no jogo só desses quatro.

Gate em 2939695: lint 0, race 0, typecheck ok, cobertura de branch 87,93%, e2e 162 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. AC1, 2, 5, 6, 8 e 9: e2e/split-undo-paid.spec.ts em desktop e celular. AC2, 4, 8 e 10: loot-split.http.test.ts. AC3, 4, 5 e 6: loot-split.integration.test.ts, incluindo dez chamadas simultâneas. AC7: loot-split-paid-backfill.integration.test.ts, com dados no formato antigo e evento arquivado. Skills: emil-design-eng, security-review, marclou-review. Revisão visual em 390 e 1440 px por ui-reviewer, sem crítico. Pendências menores fora do escopo: botão de fechar dos diálogos pequeno para toque, progresso do desfazer sem anúncio para leitor de tela, texto de apoio do botão desabilitado não alcançado pelo teclado. Conferir em produção que a leva de 2026-12-27 recebeu o vínculo.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
A leva confirmada mostra quem foi pago no jogo, por quem e quando. Staff e admin desfazem por pessoa ou em lote, com motivo: o débito do saque é estornado e a prata volta para a carteira uma única vez. Migration 0032 liga os saques antigos à leva. PR #131.
<!-- SECTION:FINAL_SUMMARY:END -->
