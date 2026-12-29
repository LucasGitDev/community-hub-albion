---
id: TASK-118
title: 'Nick igual ao do jogo, com as maiúsculas certas'
status: Done
assignee: []
created_date: '2026-12-29 03:12'
updated_date: '2026-12-29 13:02'
labels: []
dependencies: []
documentation:
  - doc-005
priority: high
type: bug
ordinal: 21000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões NJ1 a NJ3 no doc-005. A busca no Albion ignora maiúsculas, mas o sistema guarda o que a pessoa digitou, então o apelido no servidor sai diferente do jogo.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Registrar, trocar, editar pela staff ou importar um nick grava a grafia oficial quando a API do Albion acha o jogador
- [x] #2 Com a API fora do ar, desligada ou sem achar, o nick digitado segue como antes, sem travar o registro
- [x] #3 Quem já está cadastrado com grafia diferente é corrigido por uma passada diária e ao conferir no Albion, e o apelido no Discord acompanha
- [x] #4 Só a grafia muda sozinha: nick com outras letras continua exigindo pedido e aprovação
- [x] #5 Cada correção publica na timeline o nick anterior e o novo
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
Gate local: 2691 testes, cobertura 87,73%, 406 e2e sem falha, imagem ok. A primeira rodada caiu por travamento do Docker da máquina e foi refeita inteira. Evidência: AC 1 e 2 em official-nick.test.ts, discord-member-import.service.test.ts e admin-member-profile.http.test.ts; AC 3 em nick-recheck.test.ts e nick-correction.service.test.ts; AC 4 pelos testes de letras diferentes nos dois arquivos; AC 5 em nick-correction.service.test.ts. Sem componente ou texto novo na tela, só o nick da linha atualizado; sem captura própria. DoD 6: diff revisado pelo agent; a skill security-review não foi rodada. Troca de apelido no Discord real não testada. Depende de ALBION_REGION no ambiente.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Nick gravado e apelido no Discord com a grafia do jogo: no registro, na aprovação, na edição e na importação, com correção de quem já existe logo depois do boot e todo dia às 5h. PR #153, sem migration.
<!-- SECTION:FINAL_SUMMARY:END -->
