---
id: TASK-089
title: Dependências de produção com vulnerabilidade reprovam o gate
status: Done
assignee:
  - '@claude'
created_date: '2026-12-27 20:57'
updated_date: '2026-12-27 21:12'
labels: []
milestone: m-12
dependencies: []
priority: high
type: bug
ordinal: 500
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O check de vulnerabilidades do gate reprova qualquer PR desde 2026-12-27: 1 crítica (proxy-addr) e 9 altas (zod, body-parser, multer, undici, react-router, ws), publicadas depois do último gate verde. As mesmas versões estão no ar. Bloqueia o merge de todas as tasks abertas.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 pnpm audit --prod não acusa vulnerabilidade alta nem crítica
- [x] #2 Nenhuma dependência sobe de versão major
- [x] #3 Gate completo verde, com testes, e2e e smoke da imagem Docker
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [ ] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [ ] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Subir zod e react-router (diretas) para a versão corrigida, dentro do mesmo major.
2. Atualizar as transitivas pelo lockfile; override só onde o pai fixa versão exata, com faixa limitada ao mesmo major.
3. Conferir changelog de zod e react-router; rodar testes e gate completo.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Fechamento em 2026-12-27. Gate completo local verde, status summary publicado no commit. PR #121. pnpm audit --prod: No known vulnerabilities found (antes: 1 crítica, 9 altas, 5 moderadas). 160 e2e, smoke da imagem ok, coverage 87,44%. Nenhum major, nenhum override. @nestjs/platform-express foi a 12.7.6 e o resto da família Nest segue em 12.0.x: compatível, alinhar em atualização separada.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Dependências de produção atualizadas para versões corrigidas, sem major e sem mudança de código. Verificado com pnpm audit zerado e gate completo verde. PR #121.
<!-- SECTION:FINAL_SUMMARY:END -->
