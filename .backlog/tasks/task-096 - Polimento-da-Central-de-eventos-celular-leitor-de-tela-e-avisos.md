---
id: TASK-096
title: 'Polimento da Central de eventos: celular, leitor de tela e avisos'
status: To Do
assignee: []
created_date: '2026-12-28 13:30'
updated_date: '2026-12-29 20:31'
labels: []
milestone: m-12
dependencies: []
references:
  - apps/web/src/pages/StaffEvents.tsx
  - apps/web/src/components/EventSettlement.tsx
  - apps/web/src/components/AppShell.tsx
documentation:
  - doc-009
priority: medium
type: enhancement
ordinal: 2100
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Defeitos antigos encontrados pelas revisões de UI das TASK-061, 067 e 068, todos anteriores a elas. Nenhum impede o uso, mas somados deixam a tela que o caller mais usa pior, principalmente no celular.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Acerto sem ninguém presente não mostra 0% em vermelho como se fosse erro
- [ ] #2 Carregamento da lista de eventos e dos inscritos é anunciado por leitor de tela
- [ ] #3 O aviso de evento sem canal de voz aparece uma vez só na tela
- [ ] #4 A grade de 5 cartões não deixa célula vazia em 390px
- [ ] #5 O sublinhado da aba Inscritos fica alinhado ao texto no celular
- [ ] #6 Finalizar o evento leva a tela para o Acerto sem recarregar a página
- [ ] #7 Meu perfil aparece inteiro na navegação inferior em 390px
- [ ] #8 Os botões da linha do inscrito têm área de toque de pelo menos 44px no celular
- [ ] #9 Nome de evento cortado tem como ser lido inteiro, também por toque
- [ ] #10 A barra de abas do topo indica que há mais abas quando não cabem na largura
- [ ] #11 Em celular com notch a navegação inferior respeita a área segura da tela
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

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Visto na TASK-091: os botões de mover inscrito (espera e outra role) têm cerca de 24 px de altura no celular, abaixo dos 44 px; e o aviso (toast) cobre parte do roster em 390 px.

2026-12-29: o usuário não quer esforço de celular em nada que seja staff ou acima. Tudo que é ajuste de celular nesta task sai do escopo; ficam leitor de tela, avisos e computador.
<!-- SECTION:NOTES:END -->
