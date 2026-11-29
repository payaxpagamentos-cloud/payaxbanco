---
description: Abre o expediente da Sala de Operação — os funcionários-robôs pegam a fila (pedidos e ajustes) e trabalham
argument-hint: [cliente] (opcional; sem cliente = todos)
---

Abra o expediente da agência (cliente: **$ARGUMENTS**, ou todos). Siga o `CLAUDE.md`, responda em português do Brasil.

## 1. Ver a fila
- Com o Portal da Agência no ar (`AGENCIA_URL` e `AGENCIA_API_KEY` definidos no ambiente):
  `curl -s "$AGENCIA_URL/api/integracao/sala/tarefas?status=fila,ajustes,aprovada" -H "X-Api-Key: $AGENCIA_API_KEY"`
  (acrescente `&cliente=<slug>` se um cliente foi informado).
- Sem o portal: procure em `entregas/*/` os arquivos com `status: ajustes` (o campo `ajustes:` do cabeçalho diz o que mudar)
  e leia o que a dona pediu nesta conversa.
- Mostre a fila em uma tabela curta: funcionário, cliente, tarefa, status, prioridade.

## 2. Distribuir e trabalhar
Para cada tarefa (urgentes primeiro), chame o agente do funcionário: `gerente` (Gil), `trafego-pago` (Tati), `criativos` (Caio),
`social-media` (Sol) ou `relatorios` (Rui). Tarefas independentes podem rodar em paralelo. Passe ao agente:
- o id da tarefa, o pedido, os detalhes e, se for ajuste, o comentário da dona e o caminho do arquivo;
- que ele deve avisar a sala (seção "Sala de Operação" do arquivo do agente): começar → `trabalhando`, andamento com `mensagem`,
  entrega salva em `entregas/` com `status: aguardando-aprovacao`, e o pedido original → `concluida` quando a entrega estiver salva.
- Ajuste: o agente edita o mesmo arquivo, apaga a linha `ajustes:` e volta o `status` para `aguardando-aprovacao`.
- Tarefa `aprovada` que pede execução (publicar, subir anúncio, mudar verba): **não execute no expediente**. Liste para a dona
  com o bloco 🟡 do CLAUDE.md; só execute depois do "aprovado" dela para aquele item, e então marque `concluida`.

## 3. Fechar o expediente
Resumo para a dona: o que cada funcionário fez (com os arquivos), o que está esperando aprovação dela na Sala de Operação,
o que ficou bloqueado (dado faltando, conector sem login) e a próxima ação.

Nada é publicado, enviado ou gasto neste comando.
