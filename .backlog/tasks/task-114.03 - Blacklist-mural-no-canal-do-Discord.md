---
id: TASK-114.03
title: 'Blacklist: mural no canal do Discord'
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 03:26'
labels: []
milestone: m-12
dependencies:
  - TASK-114.01
documentation:
  - doc-005
parent_task_id: TASK-114
priority: high
type: feature
ordinal: 1350
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisão BL6. Canal informado em DISCORD_BLACKLIST_CHANNEL_ID, opcional.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O canal mostra uma mensagem por pessoa ativa, com nome, identificadores do jogo, texto do mural e data, sem a nota interna
- [x] #2 Adicionar, editar e tirar reflete no canal, inclusive quando o Discord esteve fora: a diferença é corrigida depois sem duplicar
- [x] #3 Mensagem apagada à mão volta, e reiniciar o servidor não duplica
- [x] #4 Sem canal configurado ou sem permissão, o resto funciona e a staff vê o motivo
- [x] #5 Nenhuma mensagem do mural menciona ou notifica alguém
- [x] #6 O CLAUDE.md explica como criar o canal e quais permissões dar ao bot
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
O canal é a fonte do que está publicado: a cada mudança, no boot e a cada 10 minutos, o bot lê as próprias mensagens com marca no rodapé, compara com as entradas ativas e publica, edita ou apaga. Sem tabela nova. Leitura incompleta do canal não publica nada. Situação do mural visível no painel. Entrada sem texto do mural também aparece (BL6).
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate completo em bc69c18: 2566 testes, cobertura 88,01%, e2e 404 ok e 0 falhas, lint e typecheck limpos. PR #150 merged.
AC1 e AC5: domain/blacklist-mural.test.ts e blacklist-mural.gateway.test.ts. AC2 e AC3: blacklist-mural.reconcile.test.ts e blacklist-mural.integration.test.ts (criar, editar, tirar, banir, desbanir, queda, reinício, mensagem apagada, duplicata). AC4: blacklist-mural.wiring.test.ts, blacklist.http.test.ts e e2e/admin-blacklist.spec.ts (desligado, ligado, erro e falha ao carregar). AC6: seção no CLAUDE.md.
Skill: emil-design-eng. Revisão de UI sem achado crítico; telas revistas em 1440 e 390. Segurança: revisão do diff pelo coordenador, que achou e corrigiu o @ do Discord saindo como nome de banido sem nick do jogo. Não toca prata nem saque.
Timeline: o mural só espelha a blacklist, cujas operações já publicam (TASK-114.01). Regras BL6 e BL7 do doc-005.
Limite: testado com canal falso; falta o primeiro uso num canal de verdade, que depende de DISCORD_BLACKLIST_CHANNEL_ID.
Ajustes de texto apontados na revisão (situação ainda carregando aparece como indisponível) ficam para a TASK-096.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Mural da blacklist num canal do Discord, com uma mensagem por pessoa ativa, reconciliado a cada mudança, no boot e a cada 10 minutos. Situação visível na tela da blacklist. Opcional por DISCORD_BLACKLIST_CHANNEL_ID. Verificado por testes com canal falso, integração com Postgres e e2e, no gate completo do PR #150.
<!-- SECTION:FINAL_SUMMARY:END -->
