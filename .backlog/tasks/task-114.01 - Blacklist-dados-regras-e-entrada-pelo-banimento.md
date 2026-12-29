---
id: TASK-114.01
title: 'Blacklist: dados, regras e entrada pelo banimento'
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 00:15'
labels: []
milestone: m-12
dependencies: []
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1330
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL2, BL3, BL4, BL7 e BL8. Banco, serviço e API, sem tela. Modelo na tesouraria: packages/shared/src/blacklist.ts e migration 0059.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Staff e admin adicionam, editam e tiram uma entrada com um ou mais identificadores; os outros recebem 403
- [x] #2 O mesmo identificador não fica em duas entradas ativas, e a recusa diz em qual já está
- [x] #3 Banir cria a entrada na mesma operação ou completa a que já existe; desbanir tira só a criada pelo banimento
- [x] #4 Quem já estava banido entra na lista ao atualizar, uma vez só
- [x] #5 A busca por coincidência segue BL4, inclusive o veto por id divergente
- [x] #6 Tirar guarda quem tirou e quando, e a pessoa pode voltar à lista
- [x] #7 Cada mudança publica na timeline sem a nota interna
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
Tabelas de entrada e identificadores com unicidade só entre ativas, regra de coincidência portada da tesouraria (BL4), serviço único usado pelas rotas e pelo banimento, dentro da mesma transação. Entrada de quem já estava banido pela própria migration, sem falhar em conflito. Sem tela (114.02), mural (114.03) nem aviso (114.04), mas com o gancho para eles.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em f79492a: lint 0, race 0, typecheck ok, 2294 testes, cobertura de branch 87,61%, e2e 271 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: blacklist.test.ts (coincidência e veto), blacklist.integration.test.ts (unicidade, corridas, migration com banidos, banir e desbanir), blacklist.http.test.ts (papéis, conflito, hierarquia, timeline sem nota). Sem UI, então sem screenshot nem skill de design. Revisão de segurança: três achados médios corrigidos com teste (corrida do último admin, hierarquia ao tirar e ao editar); baixo sobre bans:manage na TASK-052.02; baixo sistêmico: erro do banco põe os parâmetros no log, inclusive notas. Para a 114.03: BlacklistService.onChange é aguardado por quem banir ou editar, então o ouvinte do mural só pode enfileirar.

Em produção às 21:15 de 2026-12-28 (db3e3c8): banco ok, bot online.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Dados, regras e API da blacklist, com entrada automática pelo banimento e pelos banidos antigos. PR #142.
<!-- SECTION:FINAL_SUMMARY:END -->
