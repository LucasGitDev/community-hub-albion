---
id: TASK-097
title: >-
  Split confirmado: ver quem recebeu e desfazer o pago no jogo marcado por
  engano
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-28 13:34'
updated_date: '2026-12-28 13:50'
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
- [ ] #1 A leva confirmada mostra, por pessoa, se o valor foi pago no jogo ou ficou na carteira, com quem marcou e quando, e os totais de cada grupo
- [ ] #2 Staff e admin desfazem o pago no jogo de uma, várias ou todas as pessoas da leva, com motivo obrigatório
- [ ] #3 Desfazer devolve à carteira exatamente o valor daquela pessoa naquela leva, por estorno, sem editar nem apagar lançamento
- [ ] #4 Desfazer duas vezes, ou duas pessoas desfazendo ao mesmo tempo, credita uma vez só
- [ ] #5 Depois de desfazer, a pessoa consegue pedir saque desse valor, e o saque desfeito não aparece mais como pago no histórico dela
- [ ] #6 Taxa e sobra do caller também podem ser desfeitas
- [ ] #7 Funciona em leva confirmada antes desta mudança, também com o evento arquivado
- [ ] #8 Caller sem ser staff e membro recebem 403; o caller continua vendo quem recebeu no próprio evento
- [ ] #9 A tela de confirmação deixa claro quantas pessoas e quanta prata serão registradas como já pagas, e permite desmarcar todas de uma vez
- [ ] #10 Cada desfazer publica na timeline quem fez, a pessoa, o valor e o motivo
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

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Caso real do evento de 2026-12-27, informado pelo usuário em 2026-12-28. Receberam no jogo: kyng, kuro, ryuji, LOOKSAN, TUNICO, tELES. Faltam: maniaco, orunath, jaumb, tulio. Depois do deploy, a staff desfaz o pago no jogo só desses quatro.
<!-- SECTION:NOTES:END -->
