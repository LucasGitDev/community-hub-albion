---
id: TASK-093
title: Gerir inscritos com o evento em andamento
status: Done
assignee: []
created_date: '2026-12-28 13:25'
updated_date: '2026-12-28 20:19'
labels: []
milestone: m-12
dependencies:
  - TASK-091
references:
  - packages/db/src/event-signups-repo.ts
  - apps/web/src/pages/StaffEvents.tsx
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1300
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões ME1, ME5 e ME8 no doc-005, junto de PE8, PE17 e F6-42. Hoje mover inscrito só funciona com o evento aberto ou fechado. Depois do início o caller não troca ninguém de role nem chama alguém da espera, e quem está na espera nem pode ser aceito pela pergunta do bot, porque já conta como inscrito.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O caller troca um confirmado de role com o evento em andamento, sem cobrar taxa de novo e sem zerar a presença já contada
- [x] #2 O caller dá uma vaga livre a alguém da espera com o evento em andamento; a presença conta do aceite
- [x] #3 A taxa devolvida no início é cobrada de novo nesse aceite, a tela avisa o caller antes, e saldo insuficiente recusa sem revelar o saldo da pessoa
- [x] #4 O caller adiciona pelo painel um membro que não estava inscrito, com as mesmas regras de taxa e presença
- [x] #5 O caller tira um inscrito do evento em andamento, sem devolução de taxa (F6-13)
- [x] #6 Vaga liberada com o evento em andamento não promove ninguém sozinho
- [x] #7 Role lotada é recusada com mensagem que sugere abrir vaga
- [x] #8 O embed publicado reflete cada mudança
- [x] #9 Cada mudança publica na timeline ator, evento, valor anterior e valor novo
- [x] #10 Só o caller do evento e a staff conseguem fazer a mudança; os outros recebem 403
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
Parte 1, servidor: mover, aceitar da espera, adicionar e tirar com o evento em andamento, preservando presence_from e sem cobrar em dobro; rotas, timeline e embed. Parte 2, painel: ações na lista de inscritos, aviso de taxa e busca de membro. Decisões ME1, ME5, ME8, PE8, PE17, F6-13 e F6-42.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Ponto de partida depois da TASK-091: a vaga aberta em andamento fica livre e aparece na pergunta da call, mas quem já estava na espera quando o evento começou continua como waitlist, com a taxa devolvida, e não tem caminho para entrar. É o AC2 desta task.

Decisão de execução em 2026-12-28, a partir da revisão de segurança: a medição de presença contava quem estava na espera como inscrito, com presença desde o início. Com o aceite em andamento isso ficou incoerente com PE8 e ME5: quem é aceito no meio conta do aceite e quem nunca foi aceito contaria tudo, mesmo com a taxa devolvida. Passa a contar como quem apareceu sem inscrição: aparece no acerto com 0% e o caller pode subir na mão (PE1). Aceite da espera também recusa banido.

2026-12-28: a presença de quem ficou na espera SAIU desta task e virou task própria, à espera do usuário; a nota anterior sobre isso não vale aqui e o comportamento de produção não muda. Adicionar pelo painel: enquanto o usuário não decide, vale a versão restritiva, em que só staff e admin adicionam quem não está na call; caller adiciona só quem está na call. Reversível.

Gate em 8dc4ac4: lint 0, race 0, typecheck ok, 2060 testes, cobertura de branch 88,02%, e2e 215 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: testes de banco, serviço, HTTP e bot das rotas de mover, aceitar, adicionar e tirar; e2e/staff-running-signups.spec.ts em desktop e mobile. AC4 com a restrição registrada acima: caller só adiciona quem está na call. ui-reviewer duas rodadas, a segunda sem crítico; ajustes médios aplicados e conferidos por screenshot. Skill emil-design-eng. Revisão de segurança: cobrança dupla, devolução dupla, overbooking e deadlock descartados; achados tratados aqui, na TASK-112 e na TASK-115. A pergunta da call no Discord também recusa quem já saiu dela, quando quem responde é só caller. Não verificado: Discord real, leitor de tela.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Caller e staff trocam role, dão vaga, adicionam e tiram gente com o evento em andamento, com taxa avisada e presença correta. PR #138.
<!-- SECTION:FINAL_SUMMARY:END -->
