# Ficou Marcado — Salão & Barbearia

Sistema completo para salão de beleza e barbearia: **agenda geral do dia**, **agenda por profissional**, **baixa do serviço**
(comanda, desconto, pagamento dividido), **caixa**, **comissões**, **relatórios** e **agendamento pelo WhatsApp** com um robô
integrado à **Evolution API** (conexão por QR Code). Visual moderno com efeitos de vidro (glassmorphism), tema escuro e claro,
e funciona no celular. Tem banco, usuários e login próprios (não depende dos outros sistemas deste repositório).

## Multi-clientes e painel master

O sistema atende **vários salões** numa instalação só (padrão). Cada salão tem o **próprio banco de dados**
(`data/saloes/<id>.db`) e o painel master fica em `data/master.db`: um salão nunca enxerga os dados de outro.

- **Login único**: a pessoa entra com e-mail e senha, e o sistema descobre se é do master ou de qual salão.
  Por isso cada e-mail é único na plataforma (o cadastro de usuários do salão avisa se já existir).
- **Painel master** (menu *Salões* e *Plataforma*):
  - receita mensal, salões ativos, suspensos e cancelados, agendamentos de hoje e faturamento de todos os salões;
  - lista de salões com plano, mensalidade, situação, **WhatsApp conectado ou não**, uso (profissionais, clientes, agendamentos) e último acesso;
  - **novo salão** (dados, plano, mensalidade, vencimento e o administrador, com senha gerada) e edição;
  - **suspender** (com motivo: o salão não entra mais e as sessões abertas caem), **reativar** e **cancelar** (os dados ficam guardados);
  - **acessar como suporte**: entra no sistema do salão como administrador, com uma faixa "Modo suporte" e o botão de voltar ao master; fica no histórico;
  - **nova senha** para qualquer usuário de um salão;
  - **Plataforma**: endereço e chave da Evolution API (uma para todos), endereço público, contato do suporte (aparece no login), usuários master e histórico.
- **Mensalidades dos salões** (menu *Mensalidades*):
  - geradas todo mês pelo plano, valor e dia de vencimento de cada salão, a partir do **início da cobrança** (data futura = período grátis);
  - recebido e previsto no mês, a receber, em atraso; abas *Em atraso*, *Em aberto*, *Pagas*, *Isentas* e *Todas*;
  - **Receber** (PIX, boleto, cartão, transferência, dinheiro; com data e observação), **Isentar** (com motivo), **Estornar**,
    **cobrar pelo WhatsApp** (abre a conversa com o salão e a mensagem pronta) e **cobrança avulsa** (ex.: implantação);
  - **suspensão automática** de quem passar da tolerância (padrão 10 dias; pode ser desligada) e **reativação automática** quando o pagamento é registrado
    (uma suspensão feita à mão continua até o master reativar);
  - o **administrador do salão** vê uma faixa no sistema quando a mensalidade está vencendo (padrão: 5 dias antes) ou em atraso, com a data da suspensão
    e as **instruções de pagamento** configuradas em *Plataforma*;
  - o pagamento é só registrado (sem integração bancária), como no restante do sistema.
- **WhatsApp por salão**: cada salão tem a própria instância na Evolution (`fm-<salão>`) e o próprio QR Code; o salão só clica em *Conectar*.
  O webhook leva o salão no endereço (`/api/whatsapp/webhook/<salão>~<token>`).
- Lembretes e mensalidades rodam para todos os salões ativos.

Para uma instalação de **um salão só**, use `SALAO_MULTI=0` (sem painel master; a Evolution é configurada no próprio salão).

## Telas

| Menu | O que tem |
|---|---|
| **Atendimento (balcão)** | Tela para deixar aberta na recepção, atualizada a cada 15 s: relógio e números do dia; **cada profissional agora** (atendendo com barra de progresso, livre até que horas, intervalo, aguardando cliente) com o próximo cliente e as **vagas de hoje** (um toque abre o agendamento já preenchido); **fila do dia** com origem (WhatsApp, recepção ou encaixe), atrasos e botões *Chegou* e *Confirmar*; **em atendimento / dar baixa**; e **agendamentos recentes**, com aviso na tela quando alguém marca pelo WhatsApp. Busca de cliente, *Novo agendamento* e *Atender agora*. É a tela inicial da recepção. |
| **Painel** | Faturado hoje e no mês, agendamentos do dia, próximos atendimentos, gráfico dos últimos 7 dias, ocupação de cada profissional, aniversariantes da semana e estoque baixo. |
| **Agenda do dia** | Uma coluna por profissional com expediente, intervalo, bloqueios e a **linha do "agora"**. Clique num horário vago para agendar; clique num agendamento para abrir a comanda. Encaixes sobrepostos dividem a coluna. Modo **lista** para o celular. Atualiza sozinha a cada 30 s. |
| **Agenda por profissional** | A semana inteira de uma pessoa da equipe, com totais (agendamentos, concluídos, faturado, horas). O perfil *profissional* vê só a própria. |
| **Atendimento (comanda)** | Confirmar, iniciar, remarcar, faltou, cancelar (com motivo), reabrir. Incluir serviços e produtos na comanda (com comissão para outro profissional, se for o caso). **Dar baixa**: desconto em R$ ou %, acréscimo, PIX / dinheiro / débito / crédito ou **pagamento dividido**, cálculo do troco. Estorno da baixa (administrador). |
| **Encaixe** | Cliente que chegou sem horário: entra direto em atendimento, agora. |
| **Clientes** | Cadastro com WhatsApp, nascimento e observações; visitas, faltas, total gasto e histórico. |
| **WhatsApp** | **Conexão** (Evolution API + QR Code), **Conversas** (caixa de entrada; a equipe responde e assume a conversa), **Robô e mensagens** (liga/desliga e textos editáveis) e **Simulador** (testa o robô sem enviar nada). |
| **Caixa** | Entradas das baixas, despesas, sangrias, vales e suprimentos; totais por forma de pagamento; dinheiro em caixa; atendimentos aguardando baixa. |
| **Comissões** | Por profissional no período: serviços, produtos, comissão, pago e a pagar; detalhe por atendimento; registro do pagamento (lança a saída no caixa). |
| **Relatórios** | Faturamento, ticket médio, comissões, despesas e resultado; faturamento por dia, formas de pagamento, mais vendidos, melhores clientes, faltas e cancelamentos. |
| **Profissionais / Serviços / Produtos** | Expediente semanal com intervalo, serviços que cada um faz, cor na agenda, comissão (do profissional ou própria do serviço), estoque e margem dos produtos. |
| **Fidelidade / Planos de assinatura** | Módulos opcionais (veja abaixo). |
| **Configurações** | Módulos opcionais, nome e endereço do salão, intervalo da agenda, antecedência mínima, até quantos dias se agenda pelo WhatsApp, usuários e registro de alterações. |

## Módulos opcionais

Ficam **desligados** até o administrador ligar em **Configurações → Módulos opcionais**. Ligados, aparecem em Cadastros,
na baixa do atendimento, na ficha do cliente e no menu do robô do WhatsApp.

### Fidelidade (pontos)
- O cliente ganha **pontos sobre o valor pago** em cada baixa (regra configurável, ex.: 1 ponto por R$ 1,00) e recebe um aviso no WhatsApp.
- **Recompensas** cadastradas pelo salão: desconto em R$ ou **serviço grátis** (o serviço precisa estar na comanda).
- O **resgate** é feito na tela de baixa: a recepção toca na recompensa, os pontos saem do saldo e o valor é abatido.
- Extrato por cliente, ajuste manual (administrador), ranking de saldos e resumo de pontos emitidos e resgatados.
- Estornar a baixa devolve os pontos resgatados e retira os ganhos. A comissão é calculada sobre o valor efetivamente cobrado.
- No WhatsApp, a opção **Meus pontos** mostra o saldo e quais recompensas o cliente já pode trocar.

### Planos de assinatura (clube mensal)
- **Planos** com mensalidade, **serviços inclusos por mês** (quantidade ou ilimitado) e **% de desconto** nos outros serviços e em produtos.
- **Assinantes** com dia de vencimento e valor próprio (opcional). As **mensalidades** são geradas todo mês; o recebimento entra no caixa
  (estorno pela assinatura).
- Na baixa, os serviços inclusos saem de graça até o limite do mês e os demais têm o desconto do plano. Tudo automático e
  com a opção de não usar o plano naquele atendimento.
- **Mensalidade atrasada** além da tolerância (padrão 5 dias) suspende os benefícios até o pagamento. Dá para suspender, reativar e cancelar.
- Comissão de serviço coberto pelo plano: sobre o preço de tabela (padrão) ou nenhuma.
- No WhatsApp, a opção **Meu plano** mostra o plano, quanto resta no mês e a próxima mensalidade. Para quem não assina, mostra os planos disponíveis.

## Agendamento pelo WhatsApp (robô)

O cliente manda qualquer mensagem e recebe o menu:

```
1 - Agendar horário      → serviço → profissional (ou "sem preferência") → dia → horário → confirmar
2 - Meus agendamentos
3 - Cancelar agendamento
4 - Falar com atendente  → o robô pausa nessa conversa; a equipe responde em WhatsApp > Conversas
```

- Só aparecem horários realmente livres: expediente, intervalo, bloqueios, outros agendamentos e a antecedência mínima.
  Se dois clientes escolherem o mesmo horário ao mesmo tempo, o segundo recebe os horários que continuam livres.
- Cliente novo é cadastrado automaticamente (nome do WhatsApp, ou o robô pergunta).
- *0* ou *menu* volta ao início em qualquer etapa; conversa parada por 30 min recomeça.
- **Avisos automáticos**: confirmação ao agendar, remarcar ou cancelar pela recepção; **lembrete** N horas antes
  (o cliente responde *1* para confirmar ou *2* para cancelar); agradecimento após a baixa (opcional).
- Textos editáveis com `{cliente}`, `{servico}`, `{profissional}`, `{data}`, `{hora}`, `{salao}`, `{endereco}`.

### Conectar a Evolution API

1. Tenha uma **Evolution API v2** rodando (ex.: imagem Docker `atendai/evolution-api`) com a `AUTHENTICATION_API_KEY`.
2. Entre como administrador → **WhatsApp → Conexão** e informe o endereço da Evolution, a API key, o nome da instância e o
   **endereço público deste sistema** (a Evolution precisa alcançá-lo para entregar as mensagens recebidas).
3. Clique em **Conectar com QR Code**: o sistema cria a instância (se não existir), configura o webhook e mostra o QR Code,
   que se renova sozinho. Leia com o WhatsApp do salão (*Aparelhos conectados → Conectar um aparelho*). A tela muda para
   **Conectado** assim que a leitura termina.

O webhook fica em `<endereço público>/api/whatsapp/webhook/<token secreto>` e recebe `MESSAGES_UPSERT`, `CONNECTION_UPDATE`
e `QRCODE_UPDATED`. Mensagens repetidas, de grupos e de listas de transmissão são ignoradas; o que for respondido pelo próprio
celular do salão aparece na conversa. Números no endereçamento novo do WhatsApp (`@lid`) são lidos do campo alternativo.

## Perfis

| Perfil | Acesso |
|---|---|
| **Administrador** | Tudo: cadastros, configurações, conexão do WhatsApp, usuários, estornos e pagamento de comissões. |
| **Recepção** | Agenda, atendimentos e baixas, clientes, caixa, conversas do WhatsApp, comissões e relatórios. |
| **Profissional** | Só a própria agenda (dia e semana), iniciar os próprios atendimentos e as próprias comissões. |

## Como executar

Requisitos: **Node.js 22.13+**.

```bash
cd salao
npm install
npm run seed     # opcional: equipe, serviços, produtos, clientes, alguns dias de agenda, planos e recompensas (módulos ligados)
npm start        # http://localhost:3400
```

Com o seed (multi-clientes): **painel master** `master@ficoumarcado.com.br` / `master123`; salão **Studio Glamour** (com dados)
`admin@salao.com.br` / `admin123`, `recepcao@salao.com.br` e `rafael@salao.com.br` (profissional) com a senha `salao2026`;
salão **Barbearia Navalha** (vazio) `admin@navalha.com.br` / `navalha123`. Troque as senhas pelo ícone de engrenagem no rodapé do menu.
Sem o seed, entre como master e cadastre o primeiro salão.

```bash
npm test
```

### Variáveis de ambiente

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | `3400` | Porta HTTP. |
| `SALAO_MULTI` | `1` | Multi-clientes com painel master. `0` = um salão só. |
| `SALAO_MASTER_EMAIL` / `SALAO_MASTER_SENHA` / `SALAO_MASTER_NOME` | `master@ficoumarcado.com.br` / `master123` | Usuário master criado no primeiro acesso (senha de 12+ caracteres em produção). |
| `SALAO_DADOS` | `data/` | Pasta dos bancos (master.db e saloes/). |
| `SALAO_SUPORTE` | vazio | Contato do suporte no login (depois, pelo painel master). |
| `SALAO_SECRET` | aleatório | Segredo das sessões (obrigatório em produção, 32+ caracteres). |
| `SALAO_ADMIN_EMAIL` / `SALAO_ADMIN_SENHA` / `SALAO_ADMIN_NOME` | `admin@salao.com.br` / `admin123` | Modo de um salão só: administrador criado no primeiro acesso (12+ caracteres em produção). |
| `SALAO_BASE_PATH` | vazio | Publicar num caminho, ex.: `/salao`. |
| `SALAO_DB` | `data/salao.db` | Modo de um salão só: arquivo do banco SQLite. |
| `SALAO_FUSO` | `America/Sao_Paulo` | Fuso da agenda e dos lembretes. |
| `SALAO_TRUST_PROXY` | `loopback` | Atrás de proxy, use `1`. |
| `EVOLUTION_URL` / `EVOLUTION_APIKEY` / `EVOLUTION_INSTANCIA` | vazio / vazio / `salao` | Valores iniciais da Evolution (depois, pelo painel master ou, num salão só, pelo menu WhatsApp). |

### Instalação no servidor

```bash
npm run empacotar   # gera dist/salao-barbearia.zip com dependências, .env com segredos novos e LEIA-ME
```

Ou com Docker: `docker build -t salao . && docker run -p 3400:3400 -v salao-dados:/app/data -e SALAO_SECRET=... -e SALAO_MASTER_SENHA=... salao`.

## Detalhes técnicos

- Express 5 + SQLite nativo do Node (`node:sqlite`); front-end em JavaScript puro (módulos ES), sem CDN.
- Valores em centavos; horários da agenda em minutos no fuso do salão. Conflitos conferidos dentro de transação.
- Comissão calculada na baixa sobre o valor efetivamente cobrado de cada item (proporcional ao desconto/acréscimo).
- Lembretes conferidos a cada minuto pelo servidor, uma vez por agendamento (remarcar reenvia).
- Segurança: senhas com scrypt, token assinado (HMAC), limite de tentativas de login, política de segurança de conteúdo
  restrita, a API key da Evolution nunca volta para o navegador e o webhook exige o token secreto.
