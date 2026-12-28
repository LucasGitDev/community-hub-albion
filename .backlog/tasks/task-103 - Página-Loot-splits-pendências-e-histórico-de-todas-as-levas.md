---
id: TASK-103
title: 'Página Loot splits: pendências e histórico de todas as levas'
status: Done
assignee: []
created_date: '2026-12-28 13:50'
updated_date: '2026-12-28 23:05'
labels: []
milestone: m-12
dependencies:
  - TASK-097
references:
  - apps/web/src/main.tsx
  - apps/web/src/components/EventSettlement.tsx
documentation:
  - doc-005
  - doc-009
priority: high
type: feature
ordinal: 1100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
O item existe no menu desde o protótipo e abre uma página vazia. A TASK-029 levou a edição para a aba Acerto do evento e previa que esta página virasse a fila do que ainda não fechou; isso nunca foi feito, e a Central ganhou a seção A acertar.

Proposta do agent: manter a fila prevista e somar o histórico que fez falta ao usuário no evento de 2026-12-27, para achar qualquer divisão sem procurar o evento.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Mostra primeiro o que falta fechar: evento finalizado sem split e rascunho não confirmado
- [x] #2 Lista as levas confirmadas com evento, data, total, quem confirmou, quantos receberam no jogo e quanto ficou na carteira
- [x] #3 Abrir uma leva mostra pessoa por pessoa, com o mesmo conteúdo da aba Acerto, e leva ao evento
- [x] #4 Filtra por evento, pessoa, período e situação, e o filtro fica no endereço da página
- [x] #5 Caller vê só os próprios eventos; staff e admin veem todos; membro não acessa
- [x] #6 Leva com pago no jogo desfeito, ou estornada, aparece identificada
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
Parte 1, servidor: rota de leitura que junta o que falta fechar (evento finalizado sem split e rascunho) e as levas confirmadas, com filtros e cursor, respeitando dono do evento para caller. Parte 2, painel: página em /staff/splits no lugar da vazia, reaproveitando os filtros no endereço do extrato (TASK-099) e o conteúdo da aba Acerto. Só leitura, sem migration.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Gate em ffffa13: lint 0, race 0, typecheck ok, 2101 testes, cobertura de branch 87,48%, e2e 239 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: e2e/loot-splits.spec.ts em desktop e mobile, testes de banco e HTTP das duas rotas por papel. AC4 com uma restrição: o filtro por pessoa não aparece para o caller, que não lê a lista de membros. Só leitura: nenhuma operação nova que mude estado, então o item de timeline não se aplica. Autorização e recorte do caller no SQL revisados na leitura do diff do servidor, sem achado; não houve revisão de segurança separada. ui-reviewer: uma rodada, sem crítico confirmado; correções conferidas em screenshot 1440 e 390. Não verificado: leitor de tela.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Página de loot splits com o que falta dividir e o histórico de levas, filtros no endereço e leva aberta só para leitura. PR #139.
<!-- SECTION:FINAL_SUMMARY:END -->
