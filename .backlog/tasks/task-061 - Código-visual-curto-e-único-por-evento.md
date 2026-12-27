---
id: TASK-061
title: Código visual curto e único por evento
status: Done
assignee:
  - '@claude'
created_date: '2026-09-17 17:05'
updated_date: '2026-12-27 21:22'
labels:
  - eventos
  - discord
milestone: m-12
dependencies: []
documentation:
  - .backlog/docs/doc-005 - Decisões-v1.md
priority: medium
type: feature
ordinal: 3000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje um evento só é identificável pelo nome do template e pelo horário. Quando a mesma mensagem de evento passa a aparecer em mais de um canal do Discord (ver task de republicar embed), e quando dois eventos do mesmo conteúdo acontecem no mesmo dia, ninguém consegue dizer de qual evento se está falando — no canal, no ticket da staff ou na conversa em voz.

Cada evento ganha um código curto, único e legível em voz alta (ex.: `#A7K2`), gerado na criação e imutável. Ele aparece no título/rodapé do embed, na tela de eventos do painel e é aceito como identificador nos comandos do bot no lugar do UUID.

Pré-requisito prático da task de republicar o embed em outro canal: sem código, a mesma mensagem em dois canais vira dois eventos aos olhos de quem lê.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Todo evento criado recebe um código curto único, gerado uma vez e nunca alterado depois
- [x] #2 O código é legível em voz alta: sem caracteres ambíguos entre si (0/O, 1/I/l) e sem gerar palavrão
- [x] #3 Eventos já existentes na base recebem código na migration, sem colisão
- [x] #4 O código aparece no embed do Discord e na tela de eventos do painel (lista e detalhe)
- [x] #5 Os comandos do bot que hoje pedem identificador de evento aceitam o código, com e sem o `#`, sem diferenciar maiúsculas
- [x] #6 Código inexistente devolve recusa clara, não erro genérico
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [ ] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [x] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #8 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Código de 4 caracteres letra-dígito-letra-dígito (ex.: A7K2), sem caracteres ambíguos; alternar letra e dígito impede formar palavra. Exibido com #.
2. Coluna events.code única e obrigatória; migration preenche os eventos existentes por fórmula bijetora, sem colisão.
3. createEvent gera o código e tenta de novo em colisão; nada depois da criação altera o código.
4. EventDto expõe o código; embed do Discord, lista e detalhe do painel o mostram.
5. /evento aceita o código com e sem #, sem diferenciar maiúsculas; código sem evento devolve recusa própria.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Merged: PR #124 em 2026-12-27, gate completo local verde (160 e2e, coverage 87,6%). Skills: emil-design-eng e frontend-design foram pedidas ao agent executor. ui-reviewer com screenshots 1440 e 390: sem crítico; destaque no detalhe e rótulo para leitor de tela corrigidos. Migration 0030 testada com 25.591 eventos sem repetição. DoD#6 não se aplica. Não verificado: embed em Discord real. Mensagem já publicada só mostra o código na próxima sincronização do evento.

DoD#3 desmarcado: o relatório do executor não confirma a invocação das skills de design. A revisão visual foi feita pelo ui-reviewer.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Todo evento tem código curto, único e imutável, visível no embed, na central e na tela do membro, e aceito pelo /evento. Verificado com testes de colisão, migration em base cheia, e2e e gate completo. PR #124.
<!-- SECTION:FINAL_SUMMARY:END -->
