# Releasing

Como a versão e o changelog andam juntos. Objetivo: saber qual versão está no ar e o que mudou nela, inclusive
para a página **Novidades** do painel.

## A cada PR que muda algo visível

1. Adicione uma entrada em `CHANGELOG.md`, dentro de `## [Unreleased]`. Escreva em linguagem de quem usa: o que
   a pessoa consegue fazer agora, uma ou duas linhas. Sem nome de tarefa, tabela, rota ou biblioteca.
2. Agrupe por tema com `### Título` (ex.: `### Eventos e inscrição`, `### Gestão (staff e admin)`). O membro vê
   os temas na ordem em que estão no arquivo. `### Gestão (staff e admin)` só aparece para quem tem permissão no
   painel: use esse nome exato. O arquivo é público no repositório, então nada de segredo nele.
3. Não mexa na versão do `package.json` no PR. A versão sobe só ao cortar o release.

## Cortar a versão

1. Na branch atualizada com a `main`: `pnpm release patch|minor|major`.
   - `patch`: correções sem mudança de comportamento visível.
   - `minor`: funcionalidade nova retrocompatível.
   - `major`: quebra de contrato (API, schema, permissões) ou marco.
   O comando exige árvore limpa e `[Unreleased]` com item. Ele move as entradas para `## [X.Y.Z] - AAAA-MM-DD`
   (dia de Brasília), abre um `[Unreleased]` vazio, sobe o `package.json` da raiz e cria o commit
   `chore(release): vX.Y.Z`. **Não faz push.**
2. Abra o PR com esse commit e faça o merge (rebase).
3. Depois do merge, na `main` atualizada: `pnpm release tag`. Ele acha o commit que pôs a versão no
   `package.json` de `origin/main`, cria a tag anotada `vX.Y.Z` nesse commit e faz push só da tag. Se a tag já
   existe, avisa e sai sem erro.

A tag é um passo separado porque a `main` só recebe por PR com rebase, que muda o SHA: a tag só pode ser
criada depois do merge, apontando para o SHA que de fato ficou na `main`.

## Como a versão chega ao app

O `package.json` da raiz é lido no build: o pipeline de imagem passa `APP_VERSION` e o Vite lê o
`CHANGELOG.md` da raiz (importado com `?raw` na página Novidades). `GET /api/version` devolve a versão do
build; o rodapé da barra lateral mostra `vX.Y.Z · commit` e leva para `/novidades`.
