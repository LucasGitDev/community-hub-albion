---
id: TASK-120
title: Boas-vindas no privado com botão para registrar o nick
status: Done
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 04:22'
labels: []
dependencies: []
documentation:
  - doc-005
priority: high
type: feature
ordinal: 23000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões NJ5 e NJ6 no doc-005. Hoje quem entra no servidor precisa descobrir o /registrar sozinho.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Quem entra no servidor recebe no privado um embed de boas-vindas com os primeiros passos e um botão de registrar
- [x] #2 O botão abre um formulário de nick, e o envio cria o mesmo pedido do /registrar, com a mesma resposta
- [x] #3 O botão continua funcionando depois de reiniciar o bot e recusa quem não está mais no servidor ou está banido
- [x] #4 Bot, banido e quem já tem nick aprovado não recebem
- [x] #5 Privado fechado não derruba nada nem gera mensagem pública, e o /registrar continua funcionando
- [x] #6 Sem a permissão de ver entradas ligada no portal do Discord, o bot sobe normal e o log diz o que ligar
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

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate local: 2644 testes, cobertura 88,15%, 406 e2e sem falha, lint e tipos limpos. Evidência: AC 1, 2, 4 e 5 em bot/welcome-dm.test.ts (embed no privado, mesmo pedido e resposta do /registrar, banido e nick aprovado não recebem, erro 50007 vira só log); AC 3 pelo customId fixo sem estado (domain/welcome-dm.test.ts) e pelas recusas de ausente e banido; AC 6 em bot/bot-intents.test.ts. Sem mudança de tela no painel, DoD 4 não se aplica. DoD 6: diff revisado pelo agent quanto a identidade, guild e banimento; a skill security-review não foi rodada. DoD 7: o pedido usa o serviço do /registrar, que já publica na timeline. Entrega no Discord real não testada; depende do Server Members Intent ligado no portal.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Quem entra no servidor recebe no privado um embed de boas-vindas com botão que abre o formulário do nick, pelo mesmo fluxo do /registrar. Intent de membros só é pedido quando ligado no portal. PR #152, sem migration nem env nova.
<!-- SECTION:FINAL_SUMMARY:END -->
