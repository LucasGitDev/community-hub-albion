---
id: TASK-113
title: Banir remove todos os cargos do Discord
status: Done
assignee: []
created_date: '2026-12-28 16:31'
updated_date: '2026-12-28 23:28'
labels: []
milestone: m-12
dependencies:
  - TASK-112
references:
  - apps/server/src/members/member-ban.service.ts
  - apps/server/src/bot/discord-guild.gateway.ts
  - apps/web/src/components/MemberBanDialog.tsx
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1310
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Decisões BL1 e BL3 no doc-005. Hoje banir tira só o cargo Membro, e uma falha do Discord só aparece no log.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Banir remove todos os cargos que o bot consegue remover, sem expulsar a pessoa
- [x] #2 Os cargos removidos ficam guardados e aparecem ao desbanir, sem voltar sozinhos
- [x] #3 Cargo que não saiu aparece para quem baniu, com o nome e o motivo em português, e na timeline
- [x] #4 Falha do Discord não desfaz o banimento, e dá para tentar de novo pelo painel
- [x] #5 Quem está fora do servidor é banido normalmente
- [x] #6 Se um banido voltar ao servidor ou receber cargo de novo, o bot não devolve o cargo Membro
- [x] #7 O diálogo de banir descreve o efeito novo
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
Banco: guardar os cargos removidos por banimento. Servidor: porta do Discord remove todos os cargos possíveis e devolve o que não saiu, com motivo; nova tentativa pelo painel; bot não devolve o cargo Membro a banido. Painel: diálogo de banir e de desbanir. Decisões BL1 e BL3.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Achado confirmado na main em 2026-12-28: o BotModule não exporta DISCORD_GUILD_GATEWAY, e o MemberBanService (AuthModule) recebe null por causa do @Optional. Hoje banir não tira nenhum cargo no Discord, nem o Membro. Corrigido no branch desta task.

Gate em ac566cb: lint 0, race 0, typecheck ok, 2186 testes, cobertura de branch 87,4%, e2e 271 ok e 0 falhas, imagem ok, 0 vulnerabilidades altas. Evidência: testes de banco, serviço, HTTP, bot e timeline; e2e/member-ban-roles.spec.ts em desktop e mobile (desfechos do Discord interceptados, porque o bot fica desligado no e2e). ui-reviewer: duas rodadas; a primeira achou um crítico (foco inicial em Tirar cargos), corrigido; a segunda sem crítico, e os ajustes seguintes foram conferidos por screenshot. Skill emil-design-eng. Revisão de segurança sem achado alto. Limites: remoção em andamento ao desbanir ainda termina; queda no meio exige nova tentativa manual; banido que volta e ganha cargo à mão não é tratado sozinho. Não verificado: Discord real, leitor de tela.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Banir tira os cargos do Discord, guarda a lista e mostra o que não saiu, com nova tentativa. PR #140.
<!-- SECTION:FINAL_SUMMARY:END -->
