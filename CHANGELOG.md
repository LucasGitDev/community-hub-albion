# Changelog

O que muda na Toca da Turma, em linguagem de quem usa. A página **Novidades** do painel mostra este arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto adota
[Versionamento Semântico](https://semver.org/lang/pt-BR/). Como escrever e cortar uma versão: ver `RELEASING.md`.

## [Unreleased]

## [1.1.0] - 2026-12-29

### Eventos e inscrição

- Cada evento tem página própria, com horário, roles, quem está em cada uma e a sua situação. O botão "Abrir no painel" na mensagem do Discord leva direto para ela.
- Quem abre o link sem estar logado entra e volta para o evento.

### Gestão (staff e admin)

- Tela Configurações: o admin escolhe canais, cargo Membro, categoria de voz, emoji e região do Albion pelo nome, e a mudança vale na hora.

## [1.0.0] - 2026-12-29

### Eventos e inscrição

- Cada evento tem um código curto e único, para achar e citar no Discord.
- Se você entrou na call depois que o evento começou, o bot pergunta se quer se inscrever.
- Quem se inscreveu e não entrou na call recebe um aviso no privado.
- A presença só começa a contar quando você entra na call, não antes.
- Quem estava na espera volta para a vaga livre quando ela abre.
- O horário do evento pode ser editado, e as inscrições fechadas podem ser reabertas.

### Carteira e Buffunfa

- Buffunfa é a segunda moeda: tem saldo e extrato próprios, separados da prata.
- Presença em evento rende Buffunfa, paga só depois que o evento é finalizado.
- O comando `/saldo` no Discord mostra o seu saldo e os últimos lançamentos.
- O bot avisa no privado quando o seu saque ou o seu pedido da loja muda. Dá para desligar em Meu perfil.

### Loja

- A loja tem catálogo e compra com Buffunfa. A staff entrega o pedido e você acompanha o andamento.

### Entrada e nick

- O nick no painel é igual ao do jogo, com as maiúsculas certas.
- Boas-vindas no privado, com botão para registrar o seu nick.
- Quem se registra pela primeira vez diz quem o indicou. No `/registrar`, basta marcar o @ da pessoa.

### Gestão (staff e admin)

- Blacklist com tela no painel e mural no canal do Discord, com aviso para a staff.
- Banir remove todos os cargos do Discord, e a conta banida não age mais pelo bot.
- Tela Acessos: escolha o que cada pessoa pode fazer no painel, uma permissão por vez ou pelos conjuntos Caller e Staff.
- Botão que copia `/invite` com o nick de cada inscrito, para montar o grupo no jogo.
- Saque parado há mais de 24 horas gera um aviso no canal da staff.
- O pedido de nick mostra quem indicou a pessoa, no canal da staff e na fila do painel.
- Extrato da guilda com todos os lançamentos num lugar só.
- Central de eventos: adicionar, renomear e tirar roles de um evento já criado, e gerir inscritos com o evento em andamento.
- Prêmio em Buffunfa por role, visível no evento e editável no painel desde o rascunho.
- Staff abre saque para um membro.
- Ninguém aprova nem paga o próprio saque, exceto o admin.
- Página Loot splits com pendências e histórico de todas as levas.
- Split pago no jogo pode ser marcado como sacado, e o pago marcado por engano pode ser desfeito.
- Estorno de leva paga no jogo, com botão no painel.
- Presença vira o peso da divisão do loot.
