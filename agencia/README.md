# Portal da Agência — Konquiste Soluções

Portal em que os **clientes da agência** acompanham as estatísticas das campanhas, **fazem recargas por PIX** e veem o
**saldo de cada campanha**. A agência usa o mesmo portal para cadastrar campanhas, lançar/importar métricas e
**aprovar** tudo que mexe em dinheiro.

Servidor próprio (Node.js 22 + SQLite), sem depender dos outros sistemas do repositório. Tema claro e escuro.

## Como o dinheiro anda

```
Cliente pede recarga ──► PIX (QR / copia e cola) ──► admin confirma o recebimento ──► CARTEIRA do cliente
                                                                                         │
                     cliente pede "adicionar saldo à campanha" ──► admin aprova ─────────┤
                                                                                         ▼
                                                                              SALDO DA CAMPANHA
                                                                                         │
                                         métricas diárias (gasto) ◄── importadas / lançadas pela agência
```

- **Carteira**: recargas confirmadas − o que foi para as campanhas + o que voltou + ajustes. Extrato completo.
- **Saldo da campanha**: total alocado − gasto informado nas métricas. Pode ficar negativo se a plataforma gastou além (aparece como "Gasto acima do saldo").
- **Quanto dura**: saldo ÷ gasto médio dos últimos 7 dias (ou o orçamento diário, se ainda não há gasto). Abaixo do limite do cliente (padrão 3 dias) aparece o aviso **Saldo acabando**, no painel do cliente e na visão geral da agência.
- **Regra de aprovação** (a mesma do `CLAUDE.md` da agência): recarga só vira saldo quando a **admin** confirma que o dinheiro entrou; pedido de saldo do cliente ou da equipe fica **aguardando** até a admin aprovar, e o saldo é conferido no momento da aprovação. O pedido feito pela própria admin já vale.
- O portal **não** liga nem pausa anúncios nas plataformas: o status da campanha aqui é o registro. Ações nas plataformas seguem pelos agentes, com aprovação.

## Sala de Operação

Menu **Sala de Operação** (agência): os funcionários-robôs da agência — **Gil** (gerente), **Tati** (tráfego pago), **Caio** (criativos),
**Sol** (social media) e **Rui** (relatórios), os agentes de `.claude/agents` — cada um numa mesa com o que está fazendo, a fila,
o que espera aprovação e o último sinal. Embaixo: **Esperando você** (aprovar / pedir ajustes, um por um ou o grupo todo),
o **quadro** (fila → trabalhando → ajustes → aprovado/feito) e o **mural** do dia. A tela se atualiza a cada 8 segundos.

- **Entregas**: o portal lê `entregas/<cliente>/<pasta>/*.md` (pasta em `AGENCIA_ENTREGAS_DIR`; padrão `../entregas`). Cada arquivo com o cabeçalho
  do CLAUDE.md vira um item; o `status` do arquivo manda.
- **Aprovar / pedir ajustes** (só a admin) grava no arquivo (`status: aprovado` ou `status: ajustes` + `ajustes: "<comentário>"`) e uma linha em
  `entregas/<cliente>/aprovacoes.md`. Aprovar o conteúdo não publica nada.
- **Pedidos**: "Novo pedido" coloca uma tarefa na fila de um funcionário; o comando `/expediente` faz os robôs trabalharem a fila.
- **API dos robôs** (`X-Api-Key`): `GET /api/integracao/sala/tarefas?funcionario=&status=fila,ajustes`, `POST /api/integracao/sala/sinal`
  `{ funcionario, mensagem }`, `POST /api/integracao/sala/tarefas` `{ funcionario, cliente, titulo, status }`, `PATCH /api/integracao/sala/tarefas/<id>`
  `{ status: trabalhando | aguardando_aprovacao | concluida | cancelada, progresso, mensagem }`. O robô não consegue marcar `aprovada`
  nem concluir o que ainda não foi aprovado.

## Perfis

| Perfil | O que faz |
|---|---|
| **Administração** (dona da agência) | Tudo: confirma recargas, aprova/recusa pedidos de saldo, ajustes na carteira, acessos, configurações (PIX) e registro de atividades. |
| **Equipe** | Clientes, campanhas, métricas (manual, CSV), acessos de clientes. Não mexe em dinheiro. |
| **Cliente** | Painel (impressões, cliques, CTR, CPC, conversões, CPA, receita, ROAS, comparação com o período anterior, gráfico diário, por campanha e por plataforma, CSV), recargas por PIX, saldo das campanhas (pedir para adicionar ou devolver), extrato. |

## Métricas

- **Na tela**: Campanhas → campanha → *Lançar métricas do dia*.
- **CSV** (Campanhas → *Importar métricas*), com ou sem cabeçalho, separado por `;`:
  `campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita` — `campanha` é o ID na plataforma (campo "ID na plataforma"), o nome ou `#id`; data `AAAA-MM-DD` ou `DD/MM/AAAA`; valores `1.234,56`. Regravar um dia substitui.
- **API de integração** (para os agentes enviarem o que puxam do Supermetrics / AdWhispr), com o cabeçalho `X-Api-Key: <AGENCIA_API_KEY>`:
  - `POST /api/integracao/clientes/<slug>/metricas` com `{ "linhas": [{ "campanha": "META-1001", "data": "2026-11-28", "impressoes": 5400, "cliques": 120, "conversoes": 6, "gasto": 45.9, "receita": 62 }] }`
  - `GET /api/integracao/clientes/<slug>/resumo?de=AAAA-MM-DD&ate=AAAA-MM-DD` — o mesmo resumo do painel (para o `/relatorio-semanal`).

O `slug` do cliente é o perfil sem `@` (ex.: `casaorganizacaolazer`), o mesmo nome das pastas `clientes/` e `entregas/`.

## Rodar

```bash
cd agencia
npm install
cp .env.exemplo .env        # preencha segredo, senha da admin e PIX
npm run seed                # opcional: dados de demonstração (@casaorganizacaolazer)
npm start                   # http://localhost:3500
npm test
```

Acessos da demonstração: `admin@agencia.com.br` / `admin123` (ou `AGENCIA_ADMIN_SENHA`), `equipe@agencia.com.br` / `equipe123`,
`cliente@casaorganizacaolazer.com.br` / `cliente123`.

Instalação no servidor (igual ao BPO e ao PABX). Sem domínio, só IP: `AGENCIA_BASE_PATH= AGENCIA_ENDERECO=http://IP:3500 npm run empacotar`
(o portal fica na raiz, em `http://IP:3500/`; veja o LEIA-ME sobre HTTPS). O mesmo comando gera também
`dist/atualizacao-agencia-<versão>.zip`, só com o código, para atualizar um portal já instalado (sem tocar em `.env`, banco e entregas). Com domínio: `npm run empacotar` gera `dist/agencia.zip` com dependências, `.env` com segredos novos,
a pasta `entregas` e o passo a passo em `LEIA-ME.txt` (cPanel, PM2 ou Docker; publicado em `/agencia`).

Produção com Docker: `docker build -t agencia .` e monte um volume em `/app/data`. Obrigatórios: `AGENCIA_SECRET` (32+ caracteres) e
`AGENCIA_ADMIN_SENHA` (12+). Para publicar num caminho (ex.: `/agencia`), use `AGENCIA_BASE_PATH=/agencia`.

## Limites conhecidos

- A Sala lê a pasta `entregas/` do mesmo servidor: num servidor separado do repositório, sincronize a pasta (ex.: `git pull` periódico) ou deixe só os pedidos e a API.
- A confirmação do PIX é **manual** (fica assim por enquanto) (a admin confere o extrato do banco). Para baixa automática, ligar um provedor de PIX com webhook
  (ex.: Mercado Pago, Efí, Asaas) e chamar a confirmação quando o pagamento do `txid` chegar.
- O gasto vem das métricas informadas: o saldo é tão atual quanto a última importação ("Dados até" no painel).
