---
id: TASK-091
title: Mudar o número de vagas de uma role com o evento já criado
status: To Do
assignee: []
created_date: '2026-12-28 13:25'
labels: []
milestone: m-12
dependencies: []
references:
  - packages/db/src/event-signups-repo.ts
  - packages/db/src/schema.ts
documentation:
  - doc-005
priority: high
type: feature
ordinal: 10100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME3, ME4, ME5 e ME8 no doc-005. As vagas são copiadas do template na criação e nada as altera depois: se aparece mais gente, o caller não tem como abrir lugar.

Escolher quem da espera entra com o evento em andamento é da task de gestão de inscritos; aqui a vaga aberta só fica livre.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 O caller aumenta e reduz as vagas de uma role pelo painel com o evento em rascunho, aberto, fechado ou em andamento
- [ ] #2 Reduzir abaixo do número de confirmados é recusado com uma mensagem que diz quantos precisam sair antes
- [ ] #3 Aumentar com o evento aberto ou fechado promove a espera daquela role em ordem até encher as vagas novas, sem nova cobrança de taxa
- [ ] #4 Aumentar com o evento em andamento não promove ninguém sozinho, e a vaga nova aparece na pergunta do bot para quem entrou na call sem inscrição
- [ ] #5 Mudança de vagas e inscrição simultâneas nunca deixam a role com mais confirmados que vagas
- [ ] #6 Evento finalizado, cancelado ou arquivado recusa a mudança
- [ ] #7 O embed publicado mostra as vagas novas e quem foi promovido
- [ ] #8 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [ ] #9 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
