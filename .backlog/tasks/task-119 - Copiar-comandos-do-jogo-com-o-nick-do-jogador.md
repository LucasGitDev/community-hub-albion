---
id: TASK-119
title: Copiar comandos do jogo com o nick do jogador
status: Done
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 13:16'
labels: []
dependencies: []
documentation:
  - doc-005
priority: high
type: feature
ordinal: 22000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisão NJ4 no doc-005. O caller digita /invite para cada inscrito na hora de montar o grupo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Na Central de eventos, cada inscrito com nick aprovado tem um botão que copia /invite Nick com a grafia do jogo
- [x] #2 Depois de copiar, a linha mostra que aquele jogador já foi copiado, para o caller seguir a lista sem se perder
- [x] #3 Também dá para copiar só o nick
- [x] #4 Quem não tem nick aprovado mostra o motivo em vez de copiar um nome errado
- [x] #5 Se o navegador recusar a cópia, a tela avisa e mostra o texto para copiar à mão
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
Gate local: 2703 testes, cobertura 87,63%, 412 e2e sem falha, imagem ok. A primeira rodada reprovou por um teste antigo de alinhamento que media com o diálogo animando; corrigido neste PR. Evidência: invite-copy.spec.ts, desktop e celular, com leitura real da área de transferência (AC 1, 2, 3 e 4) e com a cópia recusada (AC 5); game-commands.test.ts e clipboard.test.ts. Skill emil-design-eng na execução; ui-reviewer achou um crítico (aviso de falha fora da tela), trocado por diálogo, e as telas finais foram conferidas pelo agent. DoD 6 e 7 não se aplicam: só leitura e cópia no navegador. Ficou de fora: desmarcar uma pessoa só. Safari e Firefox não testados.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Botão que copia /invite Nick para cada inscrito na Central, com marca de copiado, contagem, cópia só do nick e diálogo quando o navegador recusa. Corrige também o espaço vazio no fim da página. PR #154.
<!-- SECTION:FINAL_SUMMARY:END -->
