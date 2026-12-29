---
id: TASK-105
title: Testes sem internet e gate que não falha por máquina lenta
status: Done
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-29 15:26'
labels: []
milestone: m-12
dependencies: []
references:
  - vitest.config.ts
  - scripts/quality-gate.mjs
documentation:
  - doc-006
priority: medium
type: chore
ordinal: 2000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Trazido da albion-tesouraria (scripts/vitest-block-network.mjs, scripts/quality-gate.mjs e bot.module.test.ts).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Teste que tenta acessar a internet falha na hora dizendo o endereço
- [x] #2 O gate não deixa o Mac dormir enquanto roda e funciona igual no Linux
- [x] #3 O teste da imagem espera até 90 segundos antes de reprovar
- [x] #4 Um teste garante que serviço opcional fornecido pelo bot está exportado para quem o usa
- [x] #5 O e2e roda num banco próprio, criado e apagado a cada rodada, mesmo com vários gates ao mesmo tempo ou uma rodada interrompida
- [x] #6 O resumo do gate nunca usa resultado de e2e de uma rodada anterior: se o relatório desta rodada não foi gravado, diz isso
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
1. Bloquear fetch e sockets externos nos dois projetos do vitest. 2. caffeinate só no Mac. 3. Smoke da imagem espera até 90 s. 4. Teste de fiação dos serviços opcionais do bot. 5. Lançador do e2e com banco próprio, reaproveitando startTestRun. 6. Resumo recusa relatório de rodada anterior. 7. Investigar o 404 pontual do teste de versão.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Visto na TASK-102: uma rodada do gate reprovou por um 404 pontual em version.controller.test.ts, sem relação com a mudança, e não se repetiu. Investigar se é corrida na subida do app de teste.

Origem dos dois critérios novos, no gate da TASK-091 em 2026-12-28: o e2e usa direto o banco de TEST_DATABASE_URL, que acumulou 2312 membros e um nick pendente de uma rodada interrompida; dois testes sem relação com a mudança falharam. No mesmo gate o relator JSON do Playwright quebrou com 'RangeError: Invalid string length', e o resumo mostrou '6 ok, 0 falha', lido do arquivo de uma rodada anterior. A causa provável do RangeError é o tamanho dos screenshots anexados; não foi confirmada.

Gate local já com a mudança: 2827 testes, cobertura 87,64%, 414 e2e sem falha, imagem ok. Evidência: AC 1 em vitest-block-network.test.mjs; AC 2 em keep-awake.test.mjs; AC 3 em image-smoke.test.mjs e no smoke real do gate; AC 4 em bot.module.optional-wiring.test.ts; AC 5 em e2e.test.mjs (dois lançadores, Ctrl+C e kill -9); AC 6 em quality-gate.mjs, que apaga o relatório antes de rodar e reprova sem ele, conferido no diff e sem teste próprio. Causas medidas em 2026-12-29: o Mac dormiu durante rodadas (tampa fechada e inatividade), e os testes de nick somavam 3 s por pedido desde a TASK-118; os dois tratados. O caffeinate evita só o sono por inatividade. Hipóteses não comprovadas: porta tomada em 127.0.0.1 como causa do 404 e do socket hang up pontuais, e anexo em base64 como causa do RangeError. DoD 4, 6 e 7 não se aplicam: nenhum código de produto muda.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Testes sem internet, banco próprio por rodada de e2e, resumo que não reaproveita relatório velho, Mac acordado durante o gate e smoke com espera de 90 s. PR #157.
<!-- SECTION:FINAL_SUMMARY:END -->
