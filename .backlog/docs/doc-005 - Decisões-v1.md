---
id: doc-005
title: Decisões v1
type: specification
created_date: '2026-09-15 03:22'
updated_date: '2026-12-29 03:12'
---
Resultado do grill (R1–R3, 2026-09-15). Referência pra specs e tasks.

## Produto
| # | Decisão |
|---|---|
| Q1 | v1 enxuta: fundação, auth, nick, voice, eventos, loot split/saque. Moeda temática, cargos ping e canal temp pós-v1 (moeda sem sink = inflação sem valor). |
| Q2 | Nome no código/infra: `albion-hub`. Nome público do bot separado. |
| Q3 | Painel pra todos. Membro comum: login, saldo/extrato, pedir saque. |
| Q4 | Single-guild, `GUILD_ID` em env. |
| Q18 | UI e bot só PT-BR, sem i18n. Código, commits, tabelas em inglês. |

## Eventos e voice
| # | Decisão |
|---|---|
| Q5 | Sem presença mínima pra prata (split já é proporcional). |
| Q6 | Janela de presença = start→finish, só no canal do evento. |
| Q7 | Presente não inscrito entra no draft marcado, 0% default. |
| Q8 | Roles por template, a partir de catálogo global. |
| Q9 | Só callers oficiais criam evento na v1. |
| Q21 | `owner` único por evento, transferível por staff; recebe sobras. |
| Q26 | Estados draft→open→closed→running→finished→**archived** (+cancelled). `finished` encerra o jogo mas ainda permite editar dados, taxa e splits; `archived` é o estado final de fato e bloqueia edição (revisado 2026-09-16). Inscrição fecha manual ou no horário; `start` fecha. Cancelar em running devolve pessoas, apaga canal, fecha sessões; cancelado não aceita split; split confirmado impede cancelar. |
| Q27 | Inscrição por botões de role; lotou → lista de espera; caller move. |
| Q28 | Canal por evento criado no start (categoria configurada), apagado no finish. "Aguardando Evento" = canal fixo em config. |
| Q29 | Start arrasta só inscritos confirmados que estão em "Aguardando Evento". |
| Q30 | Heartbeat 1 min; boot fecha sessões abertas no último heartbeat e reabre pelo estado atual. |

## Prata e saque

| # | Decisão |
|---|---|
| Taxa do split | Taxa configurável **por evento**, em **porcentagem ou valor fixo** (herda default do template, editável pelo caller/dono até confirmar o split, **sem teto**). Aplicada antes da divisão; o valor retido vai **para o caller/dono** por enquanto (caixa da comunidade fica para depois). Decidido 2026-09-16. |
| # | Decisão |
|---|---|
| Q10 | Tesouraria da comunidade guarda a prata in-game; saldo no sistema = dívida com o membro; saque = staff transfere in-game. |
| Q11 | `settled` manual com `settled_by` + nota. |
| Q12 | **Sem saque mínimo** e sem taxa de saque (revisado 2026-09-16; antes: mínimo 1M). |
| Q20 | Prata inteira em `bigint`; UI formata. |
| Q22 | Confirmar split bloqueado se soma ≠ 100%. |
| Q23 | N splits por evento; cada um fecha 100%. Sobra é rara; quando houver, fica com o caller/dono do evento (confirmado 2026-09-16). |
| Q24 | Saldo negativo permitido (estorno pós-saque); bloqueia novo saque; lançamento nunca editado/apagado. |
| Q25 | `pending` reserva saldo; débito no ledger no `approved`; `rejected` libera. |

## Auth e entrada
| # | Decisão |
|---|---|
| Q13 | Papéis `member`, `caller`, `staff`, `admin`; permissões granulares seed em código na v1. |
| Q14 | Entrada = nick + aprovação staff; validação via API Albion é ajuda, não bloqueio. |
| Q31 | Aprovação muda apelido + garante cargo "Membro" (toda aprovação, inclusive troca — revisado 2026-09-15). Troca de nick: pendente, mantém acesso e apelido antigo até aprovar. Registro/troca também por slash command do bot, sem precisar do painel. |

## Infra
| # | Decisão |
|---|---|
| Q16 | VPS própria + docker compose (app + Postgres). |
| Q17 | GitHub privado + Actions desde F0. |

## Pendentes (não bloqueiam)
- Q15: servidor Albion → `ALBION_REGION` em env; confirmar com staff. Bloqueia só validação opcional de nick.
- Q16: proxy/orquestrador da VPS → rodar `docker ps --format '{{.Names}}\t{{.Image}}'` antes do deploy.

## Grelha de 2026-09-16 (pendências do usuário)
| # | Decisão |
|---|---|
| G1 | Evento `cancelled` **continua editável** pela API (só `archived` trava). Sem exploit, sem valor em travar. |
| G2 | Nick **único**: edição recusa nick já usado por outro membro. |
| G3 | Staff alcança a gestão de usuários (buscar nick, editar nick/tag, ler e escrever notas). `/admin/papeis` segue só admin. Provisório até TASK-052. |
| G4 | Semear prata pelo dev-login **fica** (mesmo portão `AUTH_DEV_LOGIN`, proibido em produção pelo env). |
| G5 | **Rotas de manutenção** (TASK-048) atrás de guard de header com token do env, sem sessão, válidas em dev e produção: ajuste de prata (`adjustment` com motivo), revalidação de nick, disparo da limpeza. **Não** permitem agir como outro usuário em produção. |
| G6 | Sessão de 30 dias mantida; quem saiu da guilda é removido pela **limpeza diária** (TASK-049): sessões e papéis caem, conta vira inativa. **Saldo e ledger nunca são tocados.** |
| G7 | `BOOTSTRAP_ADMIN_DISCORD_IDS` é semente: tirar id do env **não** revoga admin; revogação é manual pela tela de papéis. |
| G8 | Staff **pode** aprovar o próprio nick. |
| G9 | **Banimento** (TASK-050): corta acesso na hora (login, inscrição pelo embed, cargo Membro), **não** expulsa do Discord, soft delete com motivo/autor/data e desbanir, nick segue ocupado, **saldo congelado** (não zera, não saca, saque pendente não é aprovado). Staff e admin banem — provisório até TASK-052. |
| G10 | Staff e admin **leem o extrato** de qualquer jogador (TASK-051); ajuste de prata só pelo namespace de manutenção. |
| G11 | `main` protegida por ruleset do GitHub (PR + check `summary`, sem push forçado, sem deleção, sem exceção). |
| G12 | **Saque sem mínimo** confirmado. Plano B, se a fila entupir: um pedido pendente por membro — nunca ressuscitar o mínimo. |
| G13 | UI: descrição da role não entra no formulário de criação (criar é em lote, descrever é reflexivo); perfil mostra saldo disponível **e** reservado. |

## Grelha de 2026-09-17 (leva 047-051)
| # | Decisão |
|---|---|
| N1 | Ajuste da manutenção **não** ganha usuário de sistema no banco: autoria fica na origem `manual/maintenance`, no motivo e na nota do perfil. Usuário de sistema seria entidade a proteger sem ganho. |
| N2 | **Staff não bane staff nem admin** (confirmado): impede conta de staff comprometida de derrubar todos os admins. Staff bane member e caller. |
| N3 | Membro **vê o autor** do ajuste no próprio extrato lido pela rota de staff. Prata é dele; motivo sem responsável gera desconfiança. Autoria de terceiros continua fora. |
| N4 | Quem sai e volta ao servidor **não recupera papéis** automaticamente: reconceder é ato de alguém. Evita que sair-e-voltar vire caminho de recuperação de acesso. |
| N5 | "Papéis" na limpeza = `user_roles` (RBAC), não cargo do Discord. |
| N6 | Filtro "Saiu do servidor" **fica para depois**, junto com uma passada em todos os filtros da lista de membros (TASK-053). Hoje só o selo. |
| N7 | Mudança apenas de **visibilidade** não exige as skills de design; exige **revisão visual por screenshot no papel afetado**. Ritual não pega bug; olhar a tela no papel novo pega. |


## Grelha de 2026-09-17 (F6 — Buffunfa, taxa de entrada e loja)

Antecede a F6 do doc "Roadmap pós-v1". Nomes e cores já vinham decididos no doc "Identidade:
Toca da Turma e Buffunfa"; aqui ficam as regras de economia e de fila.

### Moeda no ledger
| # | Decisão |
|---|---|
| F6-1 | Buffunfa entra na **mesma** `ledger_entries`, com coluna `currency` (`silver` \| `buffunfa`). Tabela separada duplicaria triggers, estorno e telas. Risco assumido: query que esquecer o filtro soma moedas diferentes — por isso saldo e extrato passam a exigir moeda explícita na assinatura. |
| F6-2 | A coluna nasce `NOT NULL DEFAULT 'silver'` **e o default cai na mesma migration**. Não é preferência: as triggers append-only (`0011_nosy_leopardon.sql:25-33`) recusam UPDATE, então backfill é impossível — o default na criação é o único caminho, e derrubá-lo em seguida devolve a proteção contra insert sem moeda. |
| F6-3 | Índice novo de extrato com `currency` antes de `created_at`. O atual (`user_id, created_at, id`) faria toda leitura varrer as duas moedas. |
| F6-4 | `formatSilver`/`<Silver>` viram **genéricos** (`formatAmount`/`<Amount currency>`). Motivo é identidade, não código: "prata prateada, Buffunfa dourada com emoji" precisa morar num lugar só. |
| F6-5 | **Buffunfa nunca abrevia**: `340 BUF`, nunca `0,3K`. Ganhos são de unidade/dezena, gastos chegam a milhares — o valor cheio cabe. Prata continua abreviando. |
| F6-6 | **Sem saque** de Buffunfa. **Com** ajuste da staff, por `/api/maintenance/buffunfa`, mesmo guard de token da prata — sem ele, erro de taxa não tem conserto, e o ledger é append-only. |
| F6-7 | Saldo **nunca fica negativo** por compra ou taxa (recusa na transação, com `FOR UPDATE`, igual ao saque). Exceção única: **ajuste/estorno da staff pode cravar negativo** — quem ganhou por engano e já gastou precisa poder ficar devendo. |

### Ganho por evento
| # | Decisão |
|---|---|
| F6-8 | Valor **por role**, faixa **obrigatória** no template (não pode ser aberta), caller ajusta dentro dela até o fechamento. Serve para forçar o preenchimento de vaga escassa: faltam tanks, o caller sobe tank. Faixa obrigatória porque Buffunfa é criada do nada — caller generoso demais fura o sink e o ledger não volta atrás. |
| F6-9 | **Vale o valor do fechamento, para todos daquela role**, inclusive quem se inscreveu antes da subida. Pagar menos a quem se comprometeu cedo ensinaria a esperar o preço subir. |
| F6-10 | Recebe quem teve **presença ≥ 90% do tempo de vida da call** (mesmo relógio que a prata já usa). Regra **binária**: bateu os 90%, recebe o valor cheio. Proporcional em número de uma casa vira "2,7" e arredonda para nada — a prata é divisão de bolo, a Buffunfa é prêmio de comparecimento. |
| F6-11 | Evento **sem canal de voz carimbado** (`presence_channel_id` nulo) **não paga Buffunfa**, e a tela de fechamento avisa. Sem medição não há comparecimento provado. |

### Taxa de entrada
| # | Decisão |
|---|---|
| F6-12 | Cobrada em **Buffunfa**, nunca em prata. Em prata viraria barreira de dinheiro contra o membro novo, que é justamente quem tem pouca prata. |
| F6-13 | Cobrada **na inscrição**. Desistir **antes do início devolve**; depois do início, não. É o único desenho que filtra de verdade (inscrever-se de graça mantém a lista inflada) sem punir quem avisa cedo. |
| F6-14 | **Evento cancelado devolve a todos**, automático, por estorno apontando para o lançamento da taxa. |
| F6-15 | Um evento **pode cobrar e pagar**, em lançamentos separados no extrato (`−20` na inscrição, `+15` no fechamento). O líquido negativo é o ponto: é o que faz o conteúdo disputado ser disputado. Juntar num lançamento só esconderia do membro o que ele pagou. |
| F6-16 | **Sink puro**: a Buffunfa cobrada some, não vai para ninguém. É o que a diferencia da taxa do split, que vai para o caller/dono. |

### Loja
| # | Decisão |
|---|---|
| F6-17 | Item de **texto livre** (nome, descrição, preço, estoque opcional) — não catálogo tipado. Categorias tipadas na F6 seriam adivinhação; três meses de uso dizem quais existem. Itens previstos: itens do jogo, ping/criação de evento, beneficente. |
| F6-18 | Item **esgotado aparece cinza**, não some. Sumir esconde o que existe e faz o item voltar como novidade. Aparecer esgotado cria fila de espera — é o que sustenta gasto de milhares com ganho de dezenas. |
| F6-19 | Estorno de compra devolve **moeda e estoque, sempre na mesma transação**. Separar os dois faz item sumir do estoque sem ninguém receber. |
| F6-20 | Cargos e cosméticos seguem **mapeados, não automatizados** (decisão da v1). "Ping comprado com Buffunfa" fica para a F7, junto das permissões — construir um caminho paralelo agora seria construir duas vezes. |

### Fila de pedidos
| # | Decisão |
|---|---|
| F6-21 | Estados: `pending → claimed → delivered`, mais `cancelled` (comprador) e `rejected` (staff). **Sem confirmação do comprador e sem disputa** — a staff é confiável, e exigir clique do comprador encheria a fila de pedidos eternamente abertos. |
| F6-22 | `claimed` existe para a staff sinalizar "peguei este" antes de entrar no jogo: sem ele, dois membros da staff entregam o mesmo item. **`claimed` volta para `pending`** se ela desistir — o membro não pode ficar preso a um staff que sumiu. |
| F6-23 | Buffunfa **reservada** em `pending` (fora do ledger) e **lançada** em `delivered`. Mesmo desenho da fila de saques, incluindo `RESERVING_*`, trava por usuário e revalidação dentro da transação. |
| F6-24 | O comprador **cancela enquanto estiver `pending`**; depois de `claimed`, só a staff. Sem isso, clique errado vira ticket, e a fila manual já é o gargalo da fase. |

### Permissões e UI
| # | Decisão |
|---|---|
| F6-25 | `shop:manage` (publicar item, definir preço) e `shop:fulfill` (entregar pedido) ficam **no bloco `staff`**, provisórios, com os nomes já registrados para a F7. Ter a lista pronta é o motivo de a F7 ter sido adiada para depois da loja. |
| F6-26 | Chip do header mostra **as duas moedas**, Buffunfa em destaque. Buffunfa só visível dentro da loja seria invisível até o membro já ter decidido comprar — ver o número subir é o que faz voltar ao evento. |
| F6-27 | **Um** extrato, com filtro por moeda (default "todas"), cada linha marcando a moeda e o cabeçalho trazendo **os dois saldos separados, nunca somados**. A ordem cronológica é que conta a história. |
| F6-28 | Emoji: o **bot tenta criar** no boot a partir do PNG versionado, procurando por nome. Falhou (permissão, slot cheio), loga aviso e segue com `340 BUF`; o usuário cria à mão e põe a env. Precedência: **env > descoberto > texto puro**. Bot não sobe por causa de emoji é inaceitável. |
| F6-29 | A **inversão de cores** (dourado = Buffunfa, âmbar = CTA, prata = prateada) é a **primeira** task da fase, antes de qualquer tela nova: as telas novas nascem certas, e o diff isolado é revisável por screenshot (N7), o que um diff misturado com feature não seria. |

### Fora da F6 (registrado para não voltar como novidade)
Transações entre jogadores (traz lavagem de taxa de entrada e precisa de limite e rastro próprios),
ping comprado com Buffunfa (vai com a F7), automação de cargo do Discord.

### Decisões tomadas durante a TASK-056 (não vieram da grelha)
| # | Decisão |
|---|---|
| F6-30 | **Prata é abreviada no chip do header** (`1,9M`); Buffunfa continua por extenso (F6-5). Não é estética: com as duas moedas por extenso o chip estourava o header em 400px e derrubava dois e2e mobile — elementos ficavam inclicáveis em `/eventos`. O valor exato da prata está a um clique, na Carteira. |
| F6-31 | Os dois saldos viajam no `/api/me/withdrawals` (campo `balances`), sem rota nova: é a chamada que o painel já repete no polling, então o chip do header não custa uma segunda ida ao servidor. |
| F6-32 | O filtro de moeda do extrato vale **só para a tabela**. Os números do topo leem sempre a lista cronológica completa — senão o saldo sumiria da tela só porque alguém filtrou por Buffunfa. Custa uma segunda request apenas quando há filtro ativo. |
| F6-33 | `spendCurrency` (débito com `for update` + releitura na transação) nasceu na TASK-056 **sem consumidor**: é a porta que a taxa de entrada (058) e a loja (059) vão usar, e sem ela o critério de "nunca fica negativo" não teria como ser provado. |
| F6-34 | O seed do dev-login passou de `silver` para `ledger` (com `currency`), e o extrato lido pela staff também mostra os dois saldos, já que a tabela ganhou a coluna Moeda. |
| F6-35 | `BUFFUNFA_EMOJI_FILE` é env com default apontando para `assets/` do repo (mesmo padrão do `WEB_DIST_DIR`), e o Dockerfile passou a copiar `assets/`. Sem isso o bot não teria o PNG dentro da imagem para criar o emoji (F6-28). |

**Bug encontrado e corrigido no caminho:** "Ganhos no mês" e "Último split" da Carteira somavam o extrato inteiro e passaram a incluir Buffunfa no instante em que ela existiu. É exatamente o esquecimento que a F6-1 previu ao assumir o risco da tabela única — apareceu no primeiro dia, e é por isso que saldo e extrato passaram a exigir moeda explícita na assinatura (F6-3).

### Decisões tomadas durante a TASK-059 (loja)
| # | Decisão |
|---|---|
| F6-36 | **Um pedido = uma unidade**, sem coluna de quantidade. Quantidade obrigaria decidir cancelamento parcial (devolver 2 de 3?), que ninguém pediu. Comprar duas vezes resolve o caso real. |
| F6-37 | A loja **não tem coluna de moeda**: `SHOP_CURRENCY` é constante (Buffunfa). Loja aceitando prata competiria com o saque, que é a única saída de valor real do sistema. |
| F6-38 | **Nome e preço ficam congelados no pedido**, e item **nunca é apagado** — despublicar é o caminho, porque os pedidos antigos apontam para ele. Preço que muda depois não reescreve o que alguém já comprou. |
| F6-39 | A compra **não passa pelo `spendCurrency`**: aquela porta é do débito, e na loja o débito é da entrega (F6-23). A compra reserva; o lançamento nasce em `delivered`. |
| F6-40 | Trava sempre na ordem **usuário → item**. Ordem fixa evita deadlock entre dois compradores do mesmo item e de itens diferentes ao mesmo tempo. |
| F6-41 | **Teto de preço de 1e9 BUF**, com 400 explicado. Origem: o `security-review` apontou que preço acima do `int8` virava 500 mudo. Não é regra de economia, é limite de tipo. |

**Contrato que a TASK-060 consome:** `shop_orders.status = 'reserved'` — Buffunfa reservada (soma dos `reserved` em `getShopBalance`) e estoque já decrementado. Transições em `ALLOWED_SHOP_ORDER_TRANSITIONS` (`reserved → delivered | cancelled`), com checks no banco: `ledger_entry_id` not null **se e somente se** `delivered`; `handled_by`/`handled_at` sempre juntos e nunca em `reserved`; nota obrigatória no cancelamento. O kind `purchase` e o reference_type `shop_order` já existem no ledger sem consumidor — mesmo precedente do `spendCurrency` (F6-33).

### Decisões tomadas durante a TASK-058 (taxa de entrada)
| # | Decisão |
|---|---|
| F6-42 | **Quem começa o evento ainda na espera recebe a taxa de volta.** A cobrança vale para confirmado **e** para quem entra na espera — senão a espera seria a porta de entrada grátis e a lista seguiria inflada, que é justamente o que a taxa existe para resolver. Mas quem nunca teve vaga não jogou, então o `start` estorna a taxa de quem ficou na espera. Confirmado que desistiu depois do início continua sem devolução (F6-13). |
| F6-43 | Trocar de role, ou ser movido pelo caller, **não recobra nem devolve**: a taxa é do **evento**, não da vaga. A inscrição nova carrega o `fee_entry_id`. |
| F6-44 | A taxa congela em `closed`, não no arquivamento — diferente da taxa de prata do split. Dali em diante a lista já foi cobrada, e mexer no valor não teria como alcançar quem pagou. |
| F6-45 | O vínculo é `fee_entry_id` na inscrição, não uma busca por evento+usuário: quem entra, sai e volta gera mais de uma cobrança no mesmo evento, e a busca não saberia qual estornar. |
| F6-46 | Teto de `int8` na validação do valor (limite **físico**, não de política — o "sem teto" da F6-12 continua valendo). Sem ele, valor acima de 2^63-1 virava 500 do Postgres. |

**Bug encontrado e corrigido no caminho:** o PATCH de template não carregava `defaultEntryFee` na mesclagem, então **editar o nome do template zerava a taxa em silêncio**. O caller só descobriria na hora em que ninguém pagou para entrar. Os e2e de template pegaram; corrigido com teste de regressão. O mesmo padrão valeu para a faixa de Buffunfa da TASK-057, que é obrigatória e faria o PATCH recusar qualquer edição.

### Decisões tomadas durante a TASK-057 (ganho por presença)
| # | Decisão |
|---|---|
| F6-47 | O valor vigente mora na **vaga do evento**, não no template: a faixa é **snapshot**, como as vagas já eram. Mexer no template depois não mexe em evento já criado. |
| F6-48 | O valor **nasce no mínimo** da faixa. Subir é decisão do caller, e é o gesto que preenche vaga escassa (F6-8) — nascer no máximo tiraria dele o instrumento. |
| F6-49 | O pagamento da Buffunfa é **passo próprio** do acerto, não efeito do `finish` nem da confirmação do split: o split tem N levas, a Buffunfa é paga **uma** vez. Depois de paga, o valor por role congela (409 `already_paid`). |
| F6-50 | Recebe só quem tinha **inscrição ativa com role**. Presente sem inscrição aparece na lista com o motivo, e não recebe — presença sem vaga não é participação. |
| F6-51 | No **YAML** a faixa é opcional com default 0, enquanto na API e na UI é obrigatória. É o que mantém importável um template exportado antes da F6. **0 a 0 é role que não paga, nunca faixa aberta** — a obrigatoriedade da F6-8 continua valendo onde alguém decide. |
| F6-52 | Teto de schema de 10.000 BUF por role (`BUFFUNFA_ROLE_MAX`). |

**Ordem de merge, para o histórico:** a 058 (taxa) entrou antes da 057 (ganho) e ficou com o slot `0020`; a 057 foi rebaseada e regerada como `0021`, o que também trocou um `DROP TYPE`/`CREATE TYPE` do enum de lançamentos por `ALTER TYPE ... ADD VALUE` — mais seguro, e sem tocar nos lançamentos existentes.

**Armadilha que custou tempo, registrada para não repetir:** `pnpm db:generate` lê o **compilado** de `packages/shared`, não o fonte. Com o `dist/` velho depois de um rebase, a migration saiu recriando o enum **sem** o `entry_fee` que a 058 tinha acabado de adicionar — teria apagado o tipo de lançamento da taxa de entrada em produção. Rodar `turbo run build --filter=@albion-hub/shared` antes de gerar migration depois de qualquer rebase que toque `packages/shared`.

### Decisões tomadas durante a TASK-060 (fila de pedidos) — fecham a F6
| # | Decisão |
|---|---|
| F6-53 | A transição `reserved → delivered` **não existe**: entregar sem ter pegado reabre exatamente o buraco que o `claimed` fecha (dois da staff entregando o mesmo item). São dois cliques, e o segundo enxerga o primeiro. |
| F6-54 | **Estorno de pedido entregue mantém o status `delivered`** e marca `reversal_entry_id`. O ledger é append-only: desfazer uma compra é lançamento novo, não estado novo. Virar `cancelled` apagaria da tela que o pedido **foi** entregue e depois corrigido — e é isso que a staff precisa ver. |
| F6-55 | A **entrega não passa pelo `spendCurrency`** (a F6-39 falava só da compra): aquela porta abre a própria transação, e o débito precisa ser atômico com o carimbo do pedido. Mesmo raciocínio da aprovação do saque. |
| F6-56 | Cancelamento feito pelo próprio comprador grava **nota escrita pelo servidor**. O banco exige nota em todo cancelamento, mas obrigar o membro a justificar a desistência seria formulário a mais por nada. Staff que cancela escreve o motivo. |
| F6-57 | Os checks novos comparam `status::text`: usar valor de enum recém-criado na **mesma** transação do `alter type` é recusado pelo Postgres, e a migration faz as duas coisas. |

---

## F6 entregue (2026-09-17)

As seis tasks (055 a 060) estão na `main`. O ciclo fecha: o membro ganha Buffunfa comparecendo a um
evento, paga taxa para entrar num conteúdo disputado, compra um item na loja e a staff entrega pela
fila. 57 decisões registradas, todas com o motivo junto.

**O que a fase provou sobre o próprio desenho:** o risco assumido na F6-1 (moedas na mesma tabela)
apareceu no primeiro dia — "Ganhos no mês" passou a somar Buffunfa com prata — e foi por isso que
saldo e extrato passaram a exigir moeda explícita na assinatura, sem sobrecarga que aceite a
omissão. O mesmo padrão se repetiu na mesclagem do PATCH de template, onde taxa e faixa somem por
serem esquecidas na base: os dois casos são o mesmo erro, e os dois agora têm teste.

### Correção da F6-10 (TASK-073, 2026-09-17)
| # | Decisão |
|---|---|
| F6-58 | O denominador do corte de 90% é a **call**, não o evento: a janela abre na **primeira entrada registrada no canal**, nunca antes do início do evento. A F6-10 dizia "90% do tempo de vida da call" e o código media do `started_at` do evento — mas entre um e outro o bot ainda cria o canal e arrasta gente da sala de espera, e nesse intervalo ninguém pode estar na call. Em call longa o desvio some no arredondamento; em call curta ele decide o pagamento. Relato que expôs: call de menos de 1 minuto, participante presente do começo ao fim marcando **72,66%** e não recebendo nada, com o loot split da mesma tela mostrando 100%. O corte binário de 90% e a medição da prata não mudaram. |

### Revisão de F6-8, F6-48 e F6-51 (TASK-072, 2026-09-17) — a pedido do usuário
| # | Decisão |
|---|---|
| F6-8 *(revisada)* | Valor **por role**, com a faixa do template servindo de **sugestão de partida**, não de teto. O caller ajusta livremente — **em lote** ("todas as roles recebem X") ou role a role — de zero ao teto do sistema, até o fechamento. A faixa obrigatória tinha sido desenhada para conter inflação, mas o freio contra Buffunfa criada do nada é o teto de schema (F6-52), não o template: quem organiza o evento é quem sabe quanto o conteúdo vale naquele dia, e a faixa virou atrito para ele. Pedido do usuário: "pode ser que num geral, todas as roles vão ganhar X Buffunfa desde o início, depois isso mude". |
| F6-48 *(revisada)* | O valor **nasce no mínimo** da faixa, e dali em diante a faixa não limita mais nada. Nascer no mínimo continua certo porque subir é o gesto que preenche vaga escassa — nascer no máximo tiraria do caller o instrumento. |
| F6-51 *(esclarecida)* | `0 a 0` no YAML é role que **nasce** sem Buffunfa, não role que **não pode** pagar. O evento criado dela paga normalmente depois de um ajuste. Cai a frase "a obrigatoriedade da F6-8 continua valendo onde alguém decide". |
| F6-52 *(ganha peso)* | O teto de 10.000 BUF por role passa a ser a **única** regra de teto, e é o banco que garante: o check virou `event_role_slots_buffunfa_bounds` (`value between 0 and 10000`), renomeado de propósito — o nome antigo dizia "range" e passaria a mentir sobre o que ele protege. |

### Decisões tomadas durante a TASK-071 (ícone e identidade)
| # | Decisão |
|---|---|
| F6-59 | O ícone da Buffunfa **acompanha** o texto ` BUF`, não o substitui: é o texto que impede a distinção entre as moedas de depender de cor ou de a imagem carregar (mesma razão da TASK-055). O ícone é `aria-hidden` — senão o leitor de tela repetiria a moeda em cada linha do extrato. |
| F6-60 | O ícone é um `span` com `background-image`, não um `img`: o Chrome não contava a largura do `img` ao medir a coluna do extrato e o valor vazava a borda do card em 400 px. |
| F6-61 | A marca do painel continua o **brasão de espadas**; o javali é a **moeda**. Usar o javali como símbolo do servidor misturaria as duas coisas. O nome "Toca da Turma" some do header abaixo de 640 px (fica o brasão) em vez de aparecer cortado. |
| F6-62 | Assets do painel são gerados a partir do PNG de origem em tamanho de uso (64 px, 9 KB) e entram pelo bundle do Vite — **não** viram dependência de runtime do servidor, ao contrário do PNG do emoji, que o bot lê do disco. |

## Grelha de 2026-09-18 — Timeline da plataforma

Uma linha do tempo de tudo que acontece na plataforma, publicada num canal do Discord. Pedido do
usuário: "basicamente um event source de tudo que acontece". Serve para depurar e para identificar
erros, não para mostrar à guilda.

| # | Decisão |
|---|---|
| T1 | Nome **Timeline**: `#timeline` no Discord, `timeline` no código. "Events" colidiria com os eventos do Albion (raid, DG, ZvZ), que já têm tabela, tela e comando próprios. |
| T2 | Canal **só de admins**, com **todos os detalhes**: ator, alvo, valor em prata e em Buffunfa, ID do registro, hora. Como ninguém de fora vê, não há motivo para esconder valor de prata. |
| T3 | **Sem banco nesta primeira versão**, mas preparado para ter. Os serviços falam com uma interface `TimelinePublisher`; hoje o único consumidor é o Discord, e depois a gravação em banco entra atrás da mesma interface sem mexer em serviço nenhum. |
| T4 | **Uma mensagem por transição.** A alternativa (uma mensagem por ciclo, editada no lugar) fica para se o canal ficar poluído. Decisão explícita do usuário: testar primeiro. |
| T5 | Publica **depois do commit**, nunca dentro da transação. Sem banco, a mensagem é o único registro, e mostrar uma operação que foi desfeita seria pior para depurar do que não mostrar nada. |
| T6 | **Nunca obrigatório.** Sem `DISCORD_TIMELINE_CHANNEL_ID`, a timeline fica desligada. Falha do Discord não derruba nem atrasa a operação. |
| T7 | Cobertura: **tudo que já existe e altera dados** (contas, eventos, economia, loja, indicação, manutenção). Ficam de fora leitura, login e polling do painel. |
| T8 | **Inscrição em evento não aparece uma a uma.** Ao **fechar as inscrições**, sai um registro com a lista de todos que estavam inscritos. |
| T9 | **Rotas de manutenção aparecem sempre**, com o ator "manutenção": elas criam prata em produção, e sem elas o canal de auditoria ficaria cego justamente onde mais importa. |
| T10 | Formato **embed**, com as informações de T2. Quando várias chegam juntas, vão até 10 embeds por mensagem. |
| T11 | **Fila em memória** com agrupamento, respeitando o limite do Discord (cerca de 5 mensagens a cada 5 segundos por canal) e mantendo a ordem. Se o servidor reiniciar com a fila cheia, essas linhas se perdem; é aceito, porque é um extra. |
| T12 | **Sem BullMQ.** Ele exige Redis, um serviço novo em produção. Quando a timeline passar a gravar em banco, a fila persistente certa é o **pg-boss**, que guarda os jobs no Postgres já existente, sem infraestrutura nova. |
| T13 | O **canal é criado pelo admin**; o bot só recebe o ID pela env. Dar ao bot permissão de criar canal só para isso seria abrir uma permissão sem necessidade. |
| T14 | **Entra no DoD do projeto:** toda operação nova que muda estado publica na timeline depois do commit, com teste que comprova. Sem o teste, o critério vira texto que ninguém cumpre. |

## Grelha de 2026-09-19 — Split pago no jogo

O caller costuma dividir o loot **no próprio jogo**, na hora. Hoje o split credita a carteira e cada
um teria que pedir saque de uma prata que já recebeu.

| # | Decisão |
|---|---|
| SP1 | Ao confirmar o split, cada pessoa marcada como paga recebe o crédito normal **e, no mesmo ato, um saque já liquidado** do mesmo valor. Extrato mostra as duas linhas (`+X` do split, `−X` sacado), saldo líquido zero, nada entra na fila de saques. Nenhum lançamento é alterado: o ledger continua append-only. |
| SP2 | A escolha é **por pessoa**, num **modal** na confirmação, com **todos marcados por padrão** — o caller ou a staff desmarca quem não recebeu no jogo. Tudo-ou-nada obrigaria desfazer quando uma pessoa ficou sem receber, e o ledger não desfaz. |
| SP3 | **Taxa e sobra do arredondamento** (que vão para o caller) entram **pagas automaticamente**: foi o caller quem dividiu, a prata já está com ele. |
| SP4 | Marcar como pago existe **só no ato da confirmação**, junto do crédito. Depois de confirmado, o que sobrou é saldo normal e sai pela fila de saques com aprovação da staff. Impede que alguém marque como "pago" depois, sozinho, uma prata que a pessoa diz não ter recebido. |
| SP5 | Quem pode: **caller e staff** por enquanto (a permissão `distribute` do split). Vira **permissão própria** quando a F7 separar permissões de papéis — registrada para a F7. |
| SP6 | O saque automático aparece na **timeline** como "saque pago no jogo", com quem marcou: é prata saindo sem passar pela aprovação da staff, exatamente o que o canal de auditoria existe para mostrar. |
| SP7 | Quem recebeu pode desfazer o próprio "pago no jogo" se tem a permissão de desfazer: só devolve a prata ao saldo e a timeline registra quem desfez (decisão do usuário, 2026-12-28). |

## Grelha de 2026-09-20 — Saque aberto pela staff

O membro pede no Discord ou no jogo e não usa o painel; a staff precisa abrir o saque por ele.

| # | Decisão |
|---|---|
| SS1 | O saque criado pela staff nasce **`pending`**, na fila, como qualquer outro. Nascer aprovado faria de quem cria quem aprova, e some a única conferência que o saque tem. |
| SS2 | Existe o atalho **"já paguei no jogo"** marcado na criação: nasce liquidado, com quem marcou registrado, mesmo desenho da TASK-081 (SP1). Sem o atalho, registrar algo que já aconteceu custaria criar + aprovar + entregar, e é aí que a staff deixa de registrar. |
| SS3 | Quem pode: **staff e admin** (quem já trabalha a fila). O valor é limitado ao **disponível** do membro, pelo mesmo cálculo do saque normal (já desconta reservado). Passar disso seria criar prata do nada — para isso existe a rota de manutenção, com token e motivo. |
| SS4 | **Motivo obrigatório**, gravado no pedido e publicado na timeline: saque que o próprio dono não pediu precisa dizer por que existe. |
| SS5 | Entra em **dois lugares**: na fila de saques e na lista de jogadores. |
| SS6 | **Convenção de UI, daqui pra frente:** ação nova de linha entra em **menu de ações** (popup), não em mais um botão solto. Vale para a lista de jogadores e para as próximas telas. |
| SS7 | **Ninguém aprova nem paga o próprio saque**: outra pessoa da staff faz. Admin é a exceção. Vale também para abrir o próprio saque já como pago no jogo. Pedir, ver e recusar o próprio continua livre (decisão do usuário, 2026-12-28; TASK-116). |

## Grelha de 2026-09-21 — Presença como peso, e gestão da call pelo Discord

O formulário de fechamento pedia a **% do loot** de cada um (somando 100%), o que obrigava o caller a
fazer conta na mão. O que ele sabe é **quanto cada um participou**.

| # | Decisão |
|---|---|
| PE1 | O que o caller edita é **presença de 0 a 100% por pessoa**, independente — não precisa somar 100%. A divisão do loot é **derivada** dela. |
| PE2 | A presença é o **peso** da divisão: cada um recebe `presença ÷ soma das presenças`. Três pessoas com 100%, 100% e 50% recebem 40%, 40% e 20%. A tela mostra os dois números: a presença que se edita e a prata que sai dela. |
| PE3 | A presença **nasce da medição** da call (a mesma que a Buffunfa já usa) e o caller edita por cima. Nascer tudo em 100% jogaria fora a medição e viraria trabalho manual. |
| PE4 | A presença é **dado do evento**, não da leva de split: uma leva confirmada não muda quando a presença é editada depois; as próximas usam o valor novo. |
| PE5 | A **Buffunfa por presença passa a ler a presença editada** (o corte de 90% continua, sobre o número da tela). Duas medidas de presença no mesmo evento fariam o caller ajustar uma e não entender por que a outra não mudou. |
| PE6 | Quem apareceu na call e **nunca foi inscrito** continua na lista com **presença 0**: o caller vê que a pessoa esteve lá, e incluir é gesto explícito. |
| PE7 | Quem entra no meio: o bot pergunta **no chat de texto do próprio canal de voz**, com botões *Inscrever* e *Ignorar*. Sem resposta, **nada acontece** — silêncio não vira inscrição. |
| PE8 | A contagem de presença de quem entrou no meio **começa no aceite**, não em quando ele entrou na call. Quem é aceito faltando 20% do evento termina com 20% de presença (e, pelo corte, não leva Buffunfa). O caller pode subir na mão. |
| PE9 | Ao criar a call, o bot publica um **menu de gestão** no chat dela. Opções: **finalizar o evento**, **fechar a call**, **abrir a call** e **chamar os ausentes**. Iniciar evento e encerrar inscrições não entram: a call só existe depois disso. |
| PE10 | **Fechar a call** = tirar a permissão de entrar de quem não está inscrito, **deixando quem já está**. Expulsar automático tiraria do evento, num erro de inscrição, alguém que deveria estar. |
| PE11 | O menu é visível para todos (o Discord não esconde componente por cargo), então a checagem é **no clique**: só caller do evento e staff executam; os outros recebem recusa. |

### Chamar quem não entrou na call (2026-09-21, complementa PE9)
| # | Decisão |
|---|---|
| PE12 | Ao **iniciar o evento**, quem está na **sala de espera** é movido para a call (é o que o bot já faz). Ninguém é puxado de outra call: a pessoa pode estar em outro grupo, e a sala de espera é o único lugar onde entrar já significa "estou aqui para o evento". |
| PE13 | Inscrito **confirmado** que não está na call recebe **mensagem no privado** pedindo para entrar. Quem está na **lista de espera não recebe**: não tem vaga garantida, e chamar seria prometer o que o evento não tem. |
| PE14 | Privado fechado (o Discord bloqueia DM de quem não é amigo) **cai para menção no chat da call**, com a lista de quem não pôde ser avisado. Falha silenciosa faria o caller achar que chamou. |
| PE15 | O mesmo chamado é acionável **pelo menu do evento no painel** e **pelo menu da call no Discord**, com **intervalo de 5 minutos por pessoa**: dois callers clicando (ou um clicando várias vezes) viram privado repetido, e é assim que a pessoa bloqueia o bot. |
| PE16 | Isso **substitui** o "chamar os ausentes" da PE9, que era menção no chat: a ação passa a ser privado com resumo no chat da call. |

| PE17 | Aceitar alguém no meio **cobra a taxa de entrada** dele normalmente (decisão do usuário, 2026-09-21). É a única cobrança do sistema iniciada por outra pessoa, e Buffunfa não tem saque — o conserto de um engano é `/api/maintenance/buffunfa`. Quem aceita precisa saber que o evento tem taxa; a recusa por saldo insuficiente **não mostra o saldo do alvo** a quem clicou (achado do security review da TASK-086). |

## Maleabilidade do evento (2026-12-28)

Pedido do usuário: servidores parecidos fazem tudo na mão, por mensagem e tópico, justamente para poder mudar vagas, roles e o resto a qualquer hora. ME1 e ME2 são dele; ME3 a ME8 são o detalhamento proposto pelo agent ao criar as tasks, e podem ser revistas antes da implementação.

| # | Decisão |
|---|---|
| ME1 | **O evento é editável na mão, inclusive rodando.** Regra nova só trava o que mexe em lançamento já feito, apaga histórico ou tira alguém da vaga sem ninguém ter pedido. No resto, o caller do evento e a staff decidem. |
| ME2 | **Prêmio em Buffunfa o mais explícito possível**: por role, no embed do Discord e no painel, desde antes de a pessoa se inscrever, junto da condição para receber (90% de presença). |
| ME3 | Vagas por role sobem e descem em rascunho, aberto, fechado e em andamento. Reduzir abaixo do número de confirmados é **recusado**, dizendo quantos precisam sair antes: o sistema não escolhe quem perde a vaga. |
| ME4 | Abrir vaga **antes do início** promove a espera daquela role, em ordem e sem nova cobrança (a taxa foi paga ao entrar na espera). |
| ME5 | Abrir vaga **com o evento em andamento não promove sozinho**: o início já devolveu a taxa de quem estava na espera (F6-42). O caller escolhe quem entra; a taxa é cobrada como na PE17 e a presença conta do aceite, como na PE8. |
| ME6 | Roles podem ser adicionadas, renomeadas e removidas só naquele evento, sem tocar no template. Remover exige que não haja inscrição ativa na role e **não apaga** o histórico de inscrições canceladas. |
| ME7 | Horário de início e de fechamento são editáveis até o evento começar, e inscrição fechada pode ser **reaberta** antes do início. |
| ME8 | Toda mudança manual atualiza o embed e publica na timeline o valor anterior e o novo. |
| ME9 | **Presença da espera**: quem ficou na lista de espera e nunca foi aceito entra no acerto com 0%, mesmo tendo ficado na call, e o caller sobe na mão. Split já criado não muda (decisão do usuário, 2026-12-28; TASK-115). |
| ME10 | **Adicionar no meio quem não está na call** é só da staff; o caller adiciona quem está na call (decisão do usuário, 2026-12-28; já é assim desde a TASK-093). |

## Permissões por pessoa — F7 (2026-12-28)

O usuário decidiu seguir o modelo da albion-tesouraria e aprovou o desenho PF1 a PF5. PF6 a PF11 são o detalhamento do agent ao dividir as tasks, a partir do que o código do hub já garante hoje. Substitui a Q13 no que diz respeito a `caller` e `staff`, e encerra os "provisórios" de G3, F6-25 e SP5.

| # | Decisão |
|---|---|
| PF1 | **Permissão é por pessoa**, uma capacidade de cada vez, com quem concedeu e quando. A tela Acessos mostra uma caixa por capacidade e uma frase dizendo o que ela libera. |
| PF2 | O básico do membro continua automático (própria carteira, saque, loja, inscrição), e quem conduz evento sem a capacidade de mexer em qualquer um **só mexe no próprio**. |
| PF3 | **Caller e Staff viram conjuntos prontos**: um clique marca as caixas, e o admin ajusta por pessoa. Deixam de decidir acesso. |
| PF4 | **Migração sem perda e sem ganho**: quem é caller ou staff recebe exatamente o que já podia fazer. |
| PF5 | **Admin** tem acesso total e é o único que concede e remove. Nenhuma capacidade permite conceder outra. |
| PF6 | Nome da capacidade no formato `dominio:acao`, o mesmo já registrado para a loja (F6-25). Nome desconhecido no banco não concede nada. |
| PF7 | Remover permissão vale na próxima requisição. O hub lê do banco a cada uma; sem cache. |
| PF8 | A limpeza diária apaga também as permissões de quem saiu da guilda, e voltar não as devolve (estende N4 e N5). |
| PF9 | Só admin bane admin ou quem tem alguma capacidade fora do conjunto Caller. Mantém a trava atual, que protege a staff. |
| PF10 | Marcar split como pago no jogo (SP5) vira capacidade própria. Entra nos dois conjuntos, então nada muda para quem já faz. |
| PF11 | Toda concessão e remoção publica na timeline quem mudou, de quem, e o que entrou e saiu. |

## Banimento e blacklist (2026-12-28)

Pedido do usuário: banir remove todos os cargos do Discord e coloca na blacklist; blacklist parecida com a da tesouraria, com mural num canal do Discord. BL1, BL2 e o mural da BL6 são do usuário; o resto é desenho proposto a partir da tesouraria, aberto a correção até a entrega.

| # | Decisão |
|---|---|
| BL1 | **Banir remove todos os cargos do Discord**, não só o Membro (substitui essa parte da G9). O Discord não deixa o bot tirar cargo igual ou acima do dele, cargo de integração, nem mexer no dono do servidor: o que não saiu é mostrado a quem baniu. Continua sem expulsar. O resto da G9 vale: saldo congelado, nick ocupado, motivo e autor. |
| BL2 | **Banir coloca a pessoa na blacklist**, com o motivo e os identificadores conhecidos. Quem já estava banido entra também. |
| BL3 | Desbanir tira da blacklist a entrada criada pelo banimento. Os cargos **não** voltam sozinhos: a tela lista os que foram removidos, para alguém devolver conscientemente. |
| BL4 | Uma entrada é uma pessoa com vários identificadores: nick do jogo, outro nick, id do Discord, @ do Discord e id do jogador no Albion. Serve também para quem nunca teve conta. Um id que diverge impede a coincidência por nome. |
| BL5 | Blacklist sozinha **avisa e não bloqueia**, como na tesouraria. Quem bloqueia é o banimento. O aviso sai no canal da staff quando alguém da lista entra no servidor, registra nick ou se inscreve em evento, no máximo um por dia para a mesma pessoa e o mesmo tipo. |
| BL6 | **Mural**: um canal do Discord mostra a lista atual, uma mensagem por pessoa, editada quando a entrada muda e apagada quando sai. O usuário cria o canal e define quem vê; sem canal configurado, o mural fica desligado e o resto funciona. |
| BL7 | O motivo tem duas partes: o **texto do mural**, visível a quem vê o canal, e a **nota interna**, só no painel. O motivo do banimento entra como nota interna; quem bane escolhe o que vai ao mural. |
| BL8 | Adicionar, editar e tirar é de staff e admin, pelo painel e por comando no Discord, com registro na timeline. Tirar não apaga o histórico. |

## Nick do jogo e entrada no servidor (2026-12-29)

Pedido do usuário: o nick no servidor tem que ser igual ao do jogo, copiar comandos do jogo com o nick, e boas-vindas no privado com botão de registro. NJ1, NJ4 e NJ5 são dele; o resto é detalhamento do agent.

| # | Decisão |
|---|---|
| NJ1 | **O nick guardado é o do jogo, com as maiúsculas do jogo.** A pessoa digita como quiser; a grafia oficial vem da API do Albion e vale no painel, no apelido do Discord e nos comandos copiados. |
| NJ2 | A API continua sendo ajuda, não bloqueio (Q14): fora do ar ou sem achar, vale o digitado, e uma passada diária corrige depois. Só a grafia muda sozinha; nick diferente continua exigindo pedido e aprovação. |
| NJ3 | A correção vale também para quem já está cadastrado, e o apelido no Discord acompanha. |
| NJ4 | **Copiar comando com o nick**: `/invite Nick` com um clique para cada inscrito, na Central de eventos. |
| NJ5 | **Quem entra no servidor recebe no privado** um embed de boas-vindas com os primeiros passos e um botão que abre o formulário do nick. O `/registrar` fica para quem não recebeu. |
| NJ6 | Não recebe a mensagem quem é bot, está banido ou já tem nick aprovado. Privado fechado não gera erro nem aviso público. |
