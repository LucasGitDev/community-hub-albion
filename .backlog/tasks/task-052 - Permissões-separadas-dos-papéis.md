---
id: TASK-052
title: Permissões separadas dos papéis
status: Done
assignee: []
created_date: '2026-09-17 02:20'
updated_date: '2026-12-29 20:52'
labels:
  - rbac
  - backend
milestone: m-7
dependencies: []
documentation:
  - doc-005
priority: high
type: feature
ordinal: 1950
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Hoje staff é um bloco: quem é staff ganha tudo que staff faz. O admin passa a conceder capacidade a capacidade, por pessoa, como na albion-tesouraria. Desenho aprovado pelo usuário em 2026-12-28 (decisões PF1 a PF11 no doc-005).

Torna definitivas as permissões provisórias da gestão de membros, do banimento, da loja e do split pago no jogo. Entregue em partes; cada parte pode ir para produção sozinha sem ninguém perder nem ganhar acesso.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 O admin concede e remove cada capacidade por pessoa no painel
- [x] #2 Quem era caller ou staff antes da migração consegue fazer exatamente as mesmas coisas depois dela
- [x] #3 API, bot e painel decidem pela mesma lista de permissões
- [x] #4 Só admin concede ou remove permissão
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 pnpm quality sem falha bloqueante; resumo do gate colado nas notas
- [x] #2 Cada AC verificado com evidência objetiva (teste, e2e, screenshot ou saída de comando), nunca só leitura de código
- [x] #3 Skills aplicáveis do doc-003 invocadas e listadas nas notas
- [ ] #4 UI alterada: fluxo coberto por e2e e screenshots desktop 1280 e mobile 400 revisados pelo agent
- [x] #5 Comportamento confere com decisões do doc-005 (Qs citadas) e nada fora do escopo da task
- [ ] #6 Toca auth, ledger, prata ou saque: security-review sem achado crítico
- [x] #7 Notas e final summary com evidências; commits Conventional atômicos sem co-autor
- [x] #8 PR merged na main com quality gate verde; branch e worktree removidos
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Direção decidida pelo usuário em 2026-12-28: seguir o que já deu certo na albion-tesouraria. Lá a permissão é granular POR PESSOA, sem papel fixo: tabela user_permissions (user_id, subject, action, granted_by, granted_at), ability CASL compilada dessas linhas, admin com acesso total, base mínima para todo logado, tela Acessos com uma marcação por capacidade e frase do que ela libera. Fontes: TASK-112, 119, 140 e 186 da tesouraria; packages/shared/src/permissions.ts, apps/server/src/access/, apps/web/src/pages/Acessos.tsx.

Diferenças do hub que o desenho precisa tratar: member e caller têm regra de dono (caller só mexe no próprio evento) e já há staff e caller em produção, que não podem perder acesso na migração. Falta aprovar o desenho antes de implementar.

Entregue em três partes: 052.01, 052.02 (PR #159) e 052.03 (PR #161). Evidências em cada uma. DoD 4 e 6 com as ressalvas registradas na 052.03.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Permissões por pessoa: API, bot e painel decidem pela mesma lista, e o admin ajusta na tela Acessos.
<!-- SECTION:FINAL_SUMMARY:END -->
