---
id: TASK-062
title: Republicar o embed de um evento em outro canal
status: Done
assignee:
  - '@claude'
created_date: '2026-09-17 17:05'
updated_date: '2026-12-27 21:34'
labels:
  - eventos
  - discord
  - bot
milestone: m-12
dependencies:
  - TASK-061
priority: medium
type: feature
ordinal: 4000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje o embed de evento vive num canal só, fixo em `DISCORD_EVENTS_CHANNEL_ID` (TASK-022). O caller precisa chamar gente que acompanha outros canais (conteúdo específico, aliados, canal de avisos) sem mandar todo mundo para o canal de eventos.

Comando do bot que publica o embed de um evento existente em outro canal. A cópia não é um print: é a mesma mensagem viva — botões de role funcionam e a lista se atualiza junto com a original a cada mudança de inscrição.

Depende do código visual do evento (TASK-061): com o mesmo evento em dois canais, quem lê precisa ver que é o mesmo evento.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Comando do bot publica o embed de um evento existente num canal informado, identificando o evento pelo código curto
- [x] #2 Os botões de role da cópia funcionam igual aos da original: inscrever, trocar de role e sair
- [x] #3 Qualquer mudança na lista (join, leave, move, promoção da espera) atualiza todas as publicações daquele evento, não só a primeira
- [x] #4 Mudança de estado do evento (fechar, iniciar, finalizar, cancelar) reflete em todas as publicações
- [x] #5 Republicar no mesmo canal duas vezes não cria duas mensagens: edita a que já existe
- [x] #6 Canal inválido, sem permissão do bot, ou evento inexistente devolve recusa clara e não deixa publicação órfã no banco
- [x] #7 Só quem já pode mexer no evento (caller/owner/staff) pode republicar
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #8 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Tabela event_publications guarda só as cópias, única por evento e canal; a original segue em events.discord_message_id.
2. /evento republicar canal evento, para inscrições abertas, fechadas ou evento em andamento; mesma permissão de conduzir o evento.
3. sync atualiza original e cópias; falha em uma não impede as outras.
4. Mesmo canal edita a cópia existente; falha ao gravar apaga a mensagem recém-postada.
5. Cópia apagada no Discord sai do banco e não é repostada.
6. Registro na timeline após o commit.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Merged: PR #126 em 2026-12-27, gate completo local verde. 34 testes em event-republish.test.ts com gateway falso. Escolhas: cópia apagada no Discord sai do banco e não é repostada; caller pode publicar em canal onde só o bot escreve (caso do canal de avisos). Corrigido junto: inscrição no meio da call (TASK-086) não atualizava o embed. Não verificado em Discord real. DoD#3 desmarcado: nenhuma skill do doc-003 registrada. DoD#4 não se aplica (sem mudança no painel). DoD#6: diff lido inteiro pelo orquestrador, sem skill security-review. Achado antigo não corrigido: editar nome, descrição ou taxa de entrada não atualiza a mensagem no Discord.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
/evento republicar publica o embed em outro canal como mensagem viva, uma por canal, atualizada junto com a original. Verificado com 34 testes de gateway falso, migration sobre base com eventos e gate completo. PR #126.
<!-- SECTION:FINAL_SUMMARY:END -->
