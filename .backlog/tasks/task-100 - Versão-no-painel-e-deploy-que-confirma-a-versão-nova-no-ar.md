---
id: TASK-100
title: Versão no painel e deploy que confirma a versão nova no ar
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 14:15'
labels: []
milestone: m-12
dependencies: []
references:
  - .github/workflows/deploy.yml
  - scripts/local-pipeline.mjs
  - Dockerfile
documentation:
  - doc-007
priority: high
type: feature
ordinal: 1300
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Primeira parte do que o usuário quer aprender do deploy da albion-tesouraria (TASK-191 de lá; scripts/local-pipeline.mjs, Dockerfile, health/version.service.ts, RELEASING.md). Hoje o hub dispara o webhook do Easypanel e termina: ninguém sabe se a versão nova subiu, e a conferência é manual, pela data do arquivo servido.

Diferença do hub: o deploy normal sai do GitHub Actions, com build nativo por arquitetura. A confirmação precisa existir lá e no caminho local. A verificação da tesouraria aceita qualquer resposta saudável, inclusive do container antigo; aqui ela compara o commit. Atenção também: o Turbo remove do build variável de ambiente não declarada.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A API informa versão, commit e data do build, e o painel mostra versão e commit num lugar discreto
- [ ] #2 O deploy pelo Actions e o local só terminam com sucesso quando a produção responde com o commit publicado
- [ ] #3 Se a versão nova não responder no prazo, o deploy falha e diz qual commit está no ar
- [ ] #4 Deploy substituído por outro mais novo não é reportado como falha de versão
- [ ] #5 Rodar em desenvolvimento e nos testes sem essas informações não quebra nada
- [ ] #6 Nenhum segredo, inclusive a URL do webhook, aparece em log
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

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Dockerfile: APP_VERSION, APP_COMMIT e APP_BUILT_AT como build-arg e ENV só no estágio final, fora do Turbo.
2. GET /api/version lê o env em tempo de execução; ausente vira null. O JSON do health não muda.
3. Painel mostra versão e commit curto em lugar discreto, lendo a rota.
4. scripts/verify-deploy.mjs, único, usado pelo Actions e pelo pipeline local: espera o commit publicado responder; prazo esgotado falha dizendo qual commit está no ar; commit mais novo que contém o publicado conta como substituído.
5. Testes do script com servidor HTTP falso.
<!-- SECTION:PLAN:END -->
