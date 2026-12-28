---
id: TASK-104
title: 'Servidor: health com prazo, migração com trava e log de erros'
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 14:14'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/server/src/health/health.controller.ts
  - packages/db/src/migrate.ts
  - apps/server/src/main.ts
priority: high
type: enhancement
ordinal: 1600
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Correções que a albion-tesouraria já fez em código herdado do hub (health.controller.ts, migrate.ts e observability/ de lá).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Com o banco travado, o health responde indisponível em poucos segundos em vez de ficar pendurado
- [x] #2 Dois servidores subindo juntos não aplicam a mesma migration ao mesmo tempo
- [x] #3 Erro inesperado gera um log com rota, status e identificador, e o usuário recebe mensagem genérica com o mesmo identificador
- [x] #4 Cada requisição da API gera uma linha de log com duração, sem cookie, corpo, token nem dado pessoal
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em d62e9a8: lint 0, race 0, typecheck ok, cobertura de branch 87,73%, e2e 160 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. AC1: health.controller.test.ts, 503 em 3001 ms com a conexão do pool ocupada. AC2: migrate.integration.test.ts, duas chamadas simultâneas em banco vazio, falha sem o lock. AC3 e AC4: testes HTTP em observability. DoD 3: nenhuma skill de UI se aplica, sem mudança de tela. DoD 4, 6 e 7 sem marcar: não se aplicam (sem UI, não altera auth nem ledger, nenhuma operação de estado nova). O vazamento pelo log do callback do OAuth foi conferido na revisão do diff e por teste; a skill security-review não foi rodada. Não testado com dois contêineres subindo juntos.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Health responde 503 em até 3 segundos com o banco travado; migrations serializadas por lock consultivo; erro inesperado vira 500 genérico com identificador igual ao do log; uma linha de log por requisição da API, sem query, cookie, header nem corpo. PR #130.
<!-- SECTION:FINAL_SUMMARY:END -->
