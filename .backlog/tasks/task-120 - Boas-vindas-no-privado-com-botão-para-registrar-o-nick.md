---
id: TASK-120
title: Boas-vindas no privado com botão para registrar o nick
status: In Progress
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 03:12'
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
- [ ] #1 Quem entra no servidor recebe no privado um embed de boas-vindas com os primeiros passos e um botão de registrar
- [ ] #2 O botão abre um formulário de nick, e o envio cria o mesmo pedido do /registrar, com a mesma resposta
- [ ] #3 O botão continua funcionando depois de reiniciar o bot e recusa quem não está mais no servidor ou está banido
- [ ] #4 Bot, banido e quem já tem nick aprovado não recebem
- [ ] #5 Privado fechado não derruba nada nem gera mensagem pública, e o /registrar continua funcionando
- [ ] #6 Sem a permissão de ver entradas ligada no portal do Discord, o bot sobe normal e o log diz o que ligar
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
