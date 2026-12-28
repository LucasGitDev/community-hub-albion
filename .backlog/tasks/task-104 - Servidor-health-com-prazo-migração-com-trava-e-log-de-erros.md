---
id: TASK-104
title: 'Servidor: health com prazo, migração com trava e log de erros'
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 13:52'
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
- [ ] #1 Com o banco travado, o health responde indisponível em poucos segundos em vez de ficar pendurado
- [ ] #2 Dois servidores subindo juntos não aplicam a mesma migration ao mesmo tempo
- [ ] #3 Erro inesperado gera um log com rota, status e identificador, e o usuário recebe mensagem genérica com o mesmo identificador
- [ ] #4 Cada requisição da API gera uma linha de log com duração, sem cookie, corpo, token nem dado pessoal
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
