# Manager Cob

CRM de cobrança com WhatsApp (oficial da Meta ou não oficial), disparos em massa, régua automática, negativação e
ofertas de negociação no SPC Brasil, Boa Vista e Serasa, notificação extrajudicial, acordos com PIX, portal do
devedor, comissões e ranking da equipe e integração com o IXC Provedor. Tem servidor, banco e login próprios.

## Como executar

```bash
cd cobranca
npm install
npm run seed      # opcional: cria 4 empresas de demonstração com dados
npm start         # http://localhost:3400/
npm test
```

Acesso de demonstração (depois do `npm run seed`):

| Perfil | E-mail | Senha |
| --- | --- | --- |
| Master (plataforma) | master@managercob.com.br | master123 (ou `COB_ADMIN_SENHA`) |
| Gestor — Departamento de Cobrança | gestor@conectafibra.com.br | demo1234 |
| Gestor — Assessoria de Cobrança | gestor@resolve.com.br | demo1234 |
| Gestor — Escritório Jurídico | gestor@almeidacastro.adv.br | demo1234 |
| Gestor — Cobrança Terceirizada | gestor@megastore.com.br | demo1234 |

Configuração: copie `.env.exemplo` para `.env`. Em produção, `COB_SECRET` (32+ caracteres) e `COB_ADMIN_SENHA`
são obrigatórios. Com Docker: `docker build -t manager-cob . && docker run -p 3400:3400 -v cob-dados:/app/data --env-file .env manager-cob`.

## Usuário master

O master vê todas as empresas clientes, cria e edita cada uma, escolhe a **modalidade** e liga ou desliga os
**módulos** contratados (régua, WhatsApp, disparos, e-mail/SMS, negativação, ofertas, notificações, acordos,
portal PIX, comissões e IXC). Também vê usuários, auditoria e a receita recorrente, e pode entrar no ambiente de
qualquer empresa como suporte.

## Modalidades

| Modalidade | O que muda |
| --- | --- |
| Departamento de Cobrança | Cobra a própria carteira (ex.: provedor com IXC). |
| Assessoria de Cobrança | Cobra para credores: cadastro de credores, comissão por credor e repasses. |
| Escritório Jurídico | Credores, repasses e processos judiciais com fases, prazos e andamentos. |
| Cobrança Terceirizada | Envia carteiras a parceiras externas e acompanha devoluções e percentuais. |

## Perfis da empresa

- **Gestor**: tudo da empresa, inclusive integrações, régua, equipe e comissões.
- **Supervisor**: carteira inteira, disparos, negativação e relatórios.
- **Cobrador**: só a própria carteira, fila de trabalho, atendimento, acordos e promessas.
- **Advogado**: processos e clientes do jurídico.

## Funções

- **Centro de comando**: recuperado no período, carteira vencida, inadimplência, cobranças enviadas, negativados,
  acordos, promessas, recuperação por dia, aging, birôs, ranking e maiores devedores.
- **Carteira**: filtros, ações em massa (mensagem, distribuir, negativar, oferta, notificação), importação CSV e
  ficha do cliente com faturas, histórico, mensagens, acordos, birôs e processos.
- **Atendimento**: caixa de entrada do WhatsApp com a dívida do cliente ao lado e respeito à janela de 24 h.
- **Régua de cobrança**: etapas antes, no dia e depois do vencimento (WhatsApp, e-mail, SMS, tarefa, bloqueio no
  IXC, notificação, negativação e oferta), com horário permitido, opt-out e pausa para quem tem acordo ou promessa.
- **Disparos em massa** com prévia do público e agendamento; **modelos de mensagem** com variáveis.
- **Negativação** no SPC, Boa Vista e Serasa com aviso prévio (CDC art. 43, § 2º) e baixa automática no pagamento.
- **Ofertas públicas** no Serasa Recupera, SPC e Boa Vista.
- **Notificação extrajudicial** com modelos prontos, número, código de verificação e envio por WhatsApp e e-mail.
- **Acordos** com simulação, entrada e parcelas; **promessas de pagamento**; **portal do devedor** com PIX e QR Code.
- **Ranking, metas e comissões** por faixas, com fechamento e pagamento; **relatórios** em CSV; **auditoria**.
- **IXC Provedor**: importa clientes e faturas, baixa pagamentos e bloqueia/libera o acesso.

## O que depende de terceiros

- **SPC, Boa Vista e Serasa**: o modo simulado já funciona; em produção é preciso o contrato e o layout de cada
  birô (credenciais na tela de Integrações).
- **WhatsApp oficial**: exige número verificado na Meta e modelos aprovados para mensagens fora da janela de 24 h.
- **IXC**: confira na sua instância o recurso de bloqueio/desbloqueio usado pela régua.

## Tecnologia

Node 22, Express 5 e SQLite (`node:sqlite`); frontend em módulos ES sem etapa de build; testes com `node:test`.
Valores em centavos e percentuais em pontos-base (100 = 1%). Tema claro por padrão, com o escuro opcional.
