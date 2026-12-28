---
id: TASK-091
title: Mudar o número de vagas de uma role com o evento já criado
status: Done
assignee:
  - '@claude'
created_date: '2026-12-28 13:25'
updated_date: '2026-12-28 15:44'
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
ordinal: 1200
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME3, ME4, ME5 e ME8 no doc-005. As vagas são copiadas do template na criação e nada as altera depois: se aparece mais gente, o caller não tem como abrir lugar.

Escolher quem da espera entra com o evento em andamento é da task de gestão de inscritos; aqui a vaga aberta só fica livre.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O caller aumenta e reduz as vagas de uma role pelo painel com o evento em rascunho, aberto, fechado ou em andamento
- [x] #2 Reduzir abaixo do número de confirmados é recusado com uma mensagem que diz quantos precisam sair antes
- [x] #3 Aumentar com o evento aberto ou fechado promove a espera daquela role em ordem até encher as vagas novas, sem nova cobrança de taxa
- [x] #4 Aumentar com o evento em andamento não promove ninguém sozinho, e a vaga nova aparece na pergunta do bot para quem entrou na call sem inscrição
- [x] #5 Mudança de vagas e inscrição simultâneas nunca deixam a role com mais confirmados que vagas
- [x] #6 Evento finalizado, cancelado ou arquivado recusa a mudança
- [x] #7 O embed publicado mostra as vagas novas e quem foi promovido
- [x] #8 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [x] #9 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Operação nova que muda estado publica na timeline depois do commit (ator, alvo, valor, ID), com teste que comprova; falha ao publicar nunca derruba a operação
- [x] #8 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #9 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. packages/db: mudança de vagas numa transação que trava o evento (mesma trava das inscrições), recusa abaixo dos confirmados e promove a espera em ordem quando o evento está aberto ou fechado.
2. Serviço único em apps/server: timeline com antes e depois, quem foi promovido, e embed refeito pelo onEventEdited.
3. PATCH /api/events/:id/roles/:slotId/slots, para o caller do evento e a staff.
4. Central de eventos: controle de vagas por role no roster.
5. O teto de pessoas do template não limita o evento já criado (ME1); vale só o limite técnico por role.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em beb566d com banco limpo: lint 0, race 0, typecheck ok, 1853 testes, cobertura de branch 87,86%, e2e 176 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: AC1 a AC6 em event-role-slots.integration.test.ts e events-role-slots.http.test.ts; AC4 também em event-late-signup.interactions.test.ts; AC5 com duas conexões, e provado que os testes falham sem a trava; AC7 e AC8 em event-role-slots-sync.test.ts; AC9 no teste HTTP; fluxo em e2e/role-slots.spec.ts, desktop e mobile. Revisão visual por ui-reviewer sem crítico; os médios de foco e de erro durante o salvamento foram corrigidos e conferidos por screenshot. Skill emil-design-eng. DoD 6 não se aplica: não cria lançamento nem mexe em permissão. Quem sobe da espera não recebe DM. Não testado em servidor real do Discord.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
O caller e a staff mudam as vagas de uma role com o evento criado, inclusive rodando. Aumentar antes do início puxa a espera em ordem; em andamento a vaga fica livre; reduzir abaixo dos confirmados é recusado. PR #135.
<!-- SECTION:FINAL_SUMMARY:END -->
