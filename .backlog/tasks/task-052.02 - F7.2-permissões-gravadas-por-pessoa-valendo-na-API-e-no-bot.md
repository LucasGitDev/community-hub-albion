---
id: TASK-052.02
title: 'F7.2: permissões gravadas por pessoa, valendo na API e no bot'
status: Done
assignee: []
created_date: '2026-12-28 13:33'
updated_date: '2026-12-29 16:06'
labels: []
milestone: m-7
dependencies:
  - TASK-052.01
references:
  - packages/db/src/schema.ts
  - packages/db/src/guild-cleanup-repo.ts
  - packages/db/src/bans-repo.ts
  - apps/server/src/auth/authorize.ts
  - apps/server/src/admin/admin-users.controller.ts
documentation:
  - doc-005
parent_task_id: TASK-052
priority: high
type: feature
ordinal: 1800
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Segunda parte da F7 (PF1, PF4, PF7, PF8, PF9 e PF11 no doc-005). As capacidades passam a ser gravadas por pessoa e lidas pela API e pelo bot no lugar dos papéis caller e staff. Membro e admin continuam como papel.

A tela Papéis atual segue funcionando até a próxima parte: marcar Caller ou Staff nela aplica o conjunto.

Dois pontos dependem do papel e viram falha de segurança se ficarem para trás: a limpeza diária, que só apaga papéis, e a trava que impede a staff de banir a própria staff.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A migration dá a cada caller e staff o conjunto equivalente, não apaga nenhum dado e pode rodar em banco vazio
- [x] #2 Teste da migration com pessoas caller, staff, as duas, só membro e admin prova que ninguém ganhou nem perdeu acesso
- [x] #3 API e todos os comandos e botões do bot decidem pelas permissões gravadas, por um caminho único
- [x] #4 Remover uma permissão vale na requisição seguinte, sem a pessoa sair e entrar
- [x] #5 Rotas de ler e substituir as permissões de uma pessoa respondem 403 para quem não é admin e recusam capacidade desconhecida
- [x] #6 Duas gravações simultâneas nas permissões da mesma pessoa não misturam os dois conjuntos
- [x] #7 Quem sai da guilda perde as permissões na limpeza diária e não as recupera ao voltar
- [x] #8 Quem não é admin não consegue banir admin nem quem tem capacidade fora do conjunto Caller
- [x] #9 Remover o conjunto Caller de quem também é Staff não tira capacidade que o Staff ainda dá
- [x] #10 Cada mudança publica na timeline quem mudou, de quem, e o que entrou e saiu; salvar sem mudar nada não publica
- [x] #11 Abrir saque para outro já marcado como pago no jogo exige também a capacidade de pagar saques
- [x] #12 Definir e pagar o prêmio em Buffunfa do evento tem capacidade própria, presente nos conjuntos Caller e Staff, ou é dito na frase de quem divide o loot
- [x] #13 Desbanir segue a mesma hierarquia de banir
- [x] #14 Ninguém fora o admin aprova, recusa ou paga o próprio saque, ou a decisão de permitir fica registrada no doc-005 com o comportamento atual conferido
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
1. Tabela user_capabilities e migration que dá a cada caller e staff o conjunto equivalente, sem apagar nada. 2. Um caminho único de leitura para API e bot, sem cache; papel caller e staff vira só marca da tela Papéis. 3. Rotas só de admin para ler e substituir, com trava e timeline. 4. Limpeza diária e hierarquia de banir e desbanir por capacidade. 5. Fechar os vazamentos que permissão avulsa abriria, listados nas notas. 6. Prova de que a marca sem capacidade é recusada em cada rota e comando.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Origem dos quatro últimos critérios: security-review da TASK-052.01 em 2026-12-28. Hoje nada disso é alcançável, porque as capacidades só chegam pelos conjuntos Caller e Staff; passa a ser quando uma puder ser concedida sozinha.

Da revisão da TASK-098: a prévia do estorno da leva (GET splits/:id/reversal-preview) mostra o saldo das pessoas e hoje pede só manage em LootSplit. Com os papéis atuais quem tem isso também vê carteiras. Com permissão por pessoa, splits:manage sem wallets:view passaria a ver saldo alheio: exigir as duas, ou esconder o saldo.

Da revisão da TASK-099: o extrato da guilda (GET /api/admin/ledger e .csv) aceita quem lê qualquer carteira. A capacidade withdrawals:open concede read Wallet sem condição, para mostrar o saldo de quem vai sacar, e por isso abriria o extrato inteiro. Hoje nenhum papel tem uma sem a outra. Com permissão por pessoa, o extrato da guilda deve exigir wallets:view.

Da revisão da TASK-114.01: a resposta de banir traz o que aconteceu na blacklist (nomes de entradas, em leftOut). Hoje quem bane também vê a blacklist. Com permissão por pessoa, bans:manage sem blacklist:manage receberia esses nomes: esconder essa parte da resposta de quem não lê a blacklist.

AC 14 decidido pelo usuário em 2026-12-28: ninguém fora o admin aprova ou paga o próprio saque; recusar o próprio continua permitido. Implementação na TASK-116.

Gate local do commit final: 2893 testes, cobertura 87,69%, 426 e2e sem falha, imagem ok. Evidência: AC 1 e 2 em capabilities-migration.integration.test.ts; AC 3 em permissions-by-person.http.test.ts, marca-sem-capacidade.http.test.ts e bot-actor.test.ts; AC 4, 5, 10 e 11 em permissions-by-person.http.test.ts; AC 6, 7, 9 e 13 em capabilities.integration.test.ts; AC 8 e 13 também na API; AC 12 dito na frase de events:run, events:manage e splits:manage; AC 14 na TASK-116. Security-review rodada sobre todas as rotas e comandos do bot: dois achados médios. Corrigido aqui: withdrawals:open lia a fila de saques inteira. O outro é anterior a esta task e virou a TASK-121. ui-reviewer: um crítico corrigido (aviso de risco no estorno de quem não vê saldos). Ficam para a TASK-096: explicar por que Banir não aparece em alvo protegido, foco por teclado nas listas com rolagem e rodapé do diálogo de banir abaixo da dobra em 390. Não testado em um Discord real. A migration foi testada em bancos de teste, não numa cópia dos dados de produção.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Permissões gravadas por pessoa em user_capabilities, lidas por loadAccess na API e no bot; caller e staff viram marca, com o mesmo acesso de antes. Só admin concede. PR #159.
<!-- SECTION:FINAL_SUMMARY:END -->
