---
id: TASK-114.03
title: 'Blacklist: mural no canal do Discord'
status: In Progress
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-29 01:23'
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
- [ ] #1 O canal mostra uma mensagem por pessoa ativa, com nome, identificadores do jogo, texto do mural e data, sem a nota interna
- [ ] #2 Adicionar, editar e tirar reflete no canal, inclusive quando o Discord esteve fora: a diferença é corrigida depois sem duplicar
- [ ] #3 Mensagem apagada à mão volta, e reiniciar o servidor não duplica
- [ ] #4 Sem canal configurado ou sem permissão, o resto funciona e a staff vê o motivo
- [ ] #5 Nenhuma mensagem do mural menciona ou notifica alguém
- [ ] #6 O CLAUDE.md explica como criar o canal e quais permissões dar ao bot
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
O canal é a fonte do que está publicado: a cada mudança, no boot e a cada 10 minutos, o bot lê as próprias mensagens com marca no rodapé, compara com as entradas ativas e publica, edita ou apaga. Sem tabela nova. Leitura incompleta do canal não publica nada. Situação do mural visível no painel. Entrada sem texto do mural também aparece (BL6).
<!-- SECTION:PLAN:END -->
