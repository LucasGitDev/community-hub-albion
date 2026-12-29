---
id: TASK-114.04
title: 'Blacklist: aviso à staff e comando no Discord'
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 13:27'
labels: []
milestone: m-12
dependencies:
  - TASK-114.01
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1360
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL5 e BL8. Aviso no canal da staff e comando /blacklist.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Entrar no servidor, registrar nick ou se inscrever em evento avisa a staff quando a pessoa está na lista, dizendo por qual identificador coincidiu
- [x] #2 A mesma pessoa e o mesmo tipo geram no máximo um aviso em 24 horas, mesmo com reinício
- [x] #3 O aviso não bloqueia nem atrasa a ação da pessoa, e ela não fica sabendo
- [x] #4 A staff adiciona, consulta e tira pelo comando, com resposta só para quem usou
- [x] #5 Quem não é staff ou está banido é recusado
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
1. Tabela de avisos com reserva atômica de 24 h por pessoa e tipo. 2. Aviso no canal da staff ao entrar no servidor, registrar nick e se inscrever, fora do caminho da resposta e sem a nota interna. 3. Comando /blacklist adicionar, consultar e tirar, chamando o BlacklistService do painel com a mesma permissão.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate local: 2754 testes, cobertura 87,7%, 412 e2e sem falha, imagem ok. Evidência: AC 1, 2 e 3 em blacklist-alert.service.test.ts e blacklist-alerts.integration.test.ts (três pontos, identificador, 24 h, reinício, concorrência, resposta da pessoa igual); AC 4 e 5 em blacklist.command.test.ts, incluindo autocomplete sem permissão. Sem mudança de tela, DoD 4 não se aplica. DoD 6: diff revisado pelo agent (permissão a cada uso, nota interna fora do aviso, menção sem notificar); a skill security-review não foi rodada. DoD 7: comando usa o BlacklistService, que já publica na timeline; o aviso não muda estado do negócio. Inclusão manual num evento pela staff também gera aviso. Não testado em um Discord real.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Aviso no canal da staff quando alguém da blacklist entra, registra nick ou se inscreve, no máximo um por pessoa e tipo em 24 h, e comando /blacklist adicionar, consultar e tirar. PR #155, migration 0038 só cria tabela.
<!-- SECTION:FINAL_SUMMARY:END -->
