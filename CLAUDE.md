# CLAUDE.md

Guia para quem (pessoa ou assistente) for continuar este repositório. Resume o que existe, as regras
combinadas com o dono do projeto, o que foi feito e o que falta. Situação em 10/12/2026.

## O que há neste repositório

Vários sistemas independentes, cada um com servidor, banco de dados e testes próprios:

| Pasta | Sistema |
|---|---|
| `/` (`server/`, `public/`, `test/`) | Ativa BPO Financeiro |
| `taxi/` | APP Táxi |
| `pabx/` | PABX |
| `network/` | Manager Network |
| `rastreador/` | Rastreador |
| `pagamentos/` | **PAY AX Pagamentos** (o foco do trabalho recente; o resto deste guia é sobre ele) |
| `pesquisa/` | Relatórios de pesquisa usados nas decisões da PAY AX |

Cada sistema tem o seu `README.md`. Não há dependência de código entre as pastas.

## PAY AX Pagamentos (`pagamentos/`)

A PAY AX é uma **processadora de pagamentos**: emite e registra boletos e Bolepix (boleto com QR Code Pix) no
convênio dela no banco parceiro, recebe, desconta a tarifa e repassa o restante para a conta do cliente. Ela
não guarda dinheiro de cliente. Integra com o sistema de gestão do cliente (IXC Provedor homologado).

### Tecnologia

- Node 22 (CommonJS), Express 5, banco SQLite pelo `node:sqlite`, telas em JavaScript puro (módulos ES, sem
  framework nem etapa de build), testes com `node:test`.
- Dinheiro sempre em **centavos inteiros**; nada de ponto flutuante.
- Segredos (credenciais do banco, tokens de integração) ficam cifrados no banco de dados e entram só pelas
  telas do sistema (Integrações → Banco) ou pelo arquivo de ambiente do servidor. Nunca no código.

### Pastas

| Pasta | Conteúdo |
|---|---|
| `server/` | `app.js` (rotas por endereço), `api.js`, `auth.js`, `config.js`, `db.js` (esquema e migrações), `routes/`, `lib/` |
| `public/` | Backoffice (equipe da PAY AX) |
| `cliente/` | Área do Cliente (o cliente final) |
| `site/` | Site público (`payax.com.br`) e abertura de conta |
| `acesso/` | Página de ativação de acesso (`acesso.payax.com.br`) |
| `comum/` | Arquivos compartilhados entre as áreas (estilos, ícones) |
| `app/` | App da Área do Cliente para iPhone e Android (Capacitor); guia em `app/LEIA-ME.md` |
| `implantacao/` | Instalação e operação do servidor (ver abaixo) |
| `test/` | Testes automáticos |

Módulos principais em `server/lib/`: `boletos.js`, `cnab400.js` e `arquivosBanco.js` (remessa e retorno),
`bradesco.js` e `bancos.js` (conector do banco), `repasses.js`, `pix.js`, `precos.js`, `razao.js`, `ixc.js` e
`sincronismo.js` (sistema do cliente), `boletoPdf.js`, `abertura.js` e `ativacao.js`, `pld.js`, `lgpd.js`,
`conformidade.js`, `resultado.js`, `backup.js`, `rotinas.js`.

### Comandos (dentro de `pagamentos/`)

```bash
npm ci            # instalar dependências
npm run dev       # servidor local com recarga
npm test          # todos os testes
npm run demo      # dados de demonstração
npm run migrar    # aplicar migrações do banco de dados
npm run empacotar # gera dist/payax-pagamentos-<data>.tar.gz (pacote de instalação)
```

### Endereços (o mesmo servidor atende todos, pelo cabeçalho Host)

| Endereço | O que é |
|---|---|
| `pagamentos.payax.com.br` | Backoffice e API; também recebe o webhook do banco |
| `payax.com.br` e `www` | Site público; a Área do Cliente fica em `/cliente` |
| `acesso.payax.com.br` | Ativação do primeiro acesso |

Os tokens do Backoffice e da Área do Cliente não valem um no outro. O cliente nunca vê o custo do banco nem a
margem da PAY AX.

## Regras combinadas com o dono do projeto

1. **Segredos nunca no chat nem no código.** Senhas, tokens, Client Secret, chaves privadas e o arquivo do
   certificado A1 entram só nas telas do sistema ou direto no servidor. A chave do certificado do site
   (`/root/ssl-ov/*.key`) nunca sai do servidor.
2. **O nome do banco parceiro não é dito a terceiros.** Em textos para clientes e parceiros, escrever "banco
   parceiro". O nome aparece só onde é obrigatório (o boleto, o arquivo do banco) e internamente.
3. **Nada fora das normas.** A PAY AX é só a processadora: foram descartados PAY AX como filial no sistema do
   cliente, subcontas em outros provedores, BaaS, cliente abrindo convênio próprio e conta escrow.
4. **Não inventar** textos legais, estatísticas nem dados de contato.
5. **Não copiar a identidade visual** de bancos ou de terceiros.
6. **Commits** em nome de `PAY AX <noreply@payax.com.br>`, sem linhas de coautoria. Sem pull request, a não
   ser que seja pedido. O trabalho vai para o branch `claude/awesome-hawking-11sx73`.
7. **Antes de qualquer comando no servidor**, o operador confirma que está no servidor certo (ver Produção).
8. O dono trabalha muito pelo celular: prefere textos prontos para copiar (e-mails, mensagens, comandos em um
   bloco só) e passos numerados e curtos.
9. Dados pessoais e nomes de clientes não entram em buscas na internet nem em serviços externos.

## Produção

- Servidor próprio com HestiaCP; o sistema roda em `/opt/payax/pagamentos`, como serviço
  `payax-pagamentos`, escutando só em `127.0.0.1`. O nginx do Hestia encaminha os três endereços por um
  modelo de proxy chamado `payax`. Configuração em `/etc/payax/pagamentos.env`.
- O terminal do servidor mostra `root@payax` (antes mostrava `root@srv1`; a mudança apareceu em 09/12/2026,
  ao que tudo indica quando a senha foi trocada pelo painel da hospedagem). Para conferir que é o servidor certo:
  `ls /etc/payax/pagamentos.env /root/ssl-ov/`.
- Modo do banco em produção: **arquivo (CNAB 400)**. A API do banco ainda não está ligada.
- Pacote instalado: `payax-pagamentos-20261209-1510`.

### Instalar uma versão nova

```bash
# no computador: enviar o pacote
scp payax-pagamentos-AAAAMMDD-HHMM.tar.gz root@SERVIDOR:/root/

# no servidor
cd /root && tar xzf payax-pagamentos-AAAAMMDD-HHMM.tar.gz && cd payax-pagamentos-AAAAMMDD-HHMM/ && \
./implantacao/instalar.sh --dominio pagamentos.payax.com.br --site payax.com.br --acesso acesso.payax.com.br \
  --email-admin ti@payax.com.br --hestia auto --sem-copia-externa
```

O instalador roda `implantacao/verificar.sh` no fim (DNS, HTTPS, certificado, TLS, CAA).

### Certificado do endereço do sistema (importante)

- `pagamentos.payax.com.br` usa um **certificado próprio OV** (Sectigo, organização PAY AX Brasil Ltda),
  exigido pelo banco para o webhook. Instalado em 09/12/2026. **Vale até 23/06/2027 e não renova sozinho.**
- Foi instalado por `implantacao/certificado.sh`, que lê o que a certificadora entregou em `/root/ssl-ov`,
  confere tudo, desliga o Let's Encrypt só nesse endereço, instala pelo Hestia e volta ao anterior se falhar.
- **Use só pacotes de 07/12/2026 em diante.** Os instaladores anteriores pediam Let's Encrypt em todo
  endereço e trocariam o certificado OV por um comum, quebrando o cadastro do webhook no banco.
- Renovação: uns 45 dias antes do vencimento, pedir a reemissão à certificadora, pôr o arquivo novo em
  `/root/ssl-ov`, rodar `certificado.sh` de novo e avisar o banco (o cadastro deles usa o certificado).
  O `verificar.sh` avisa quando chegar a hora.
- O site e a ativação continuam com Let's Encrypt, renovado pelo Hestia.

## O que foi feito (novembro e dezembro de 2026)

**Dinheiro e regras**
- Repasse imediato: nenhum valor de cliente fica parado na conta da PAY AX; conta de destino do cliente
  (mesmo CNPJ) obrigatória antes de emitir.
- Preço simples: Tarifa Boleto e Tarifa Bolepix fixas por título pago, congeladas no boleto na emissão.
- Split pelo banco (rateio de crédito no arquivo CNAB) e modelo de liquidação configurável.
- Limite mensal, número de controle do cliente dentro das normas, correções de falhas graves de dinheiro
  encontradas em revisão.

**Boletos e banco**
- Emissão, registro por arquivo CNAB 400 (remessa e retorno, com conciliação), cancelamento e baixa.
- Boleto em PDF de verdade, com link assinado que abre o PDF atualizado, e logo do cliente no boleto.
- Estrutura pronta para outros bancos (`server/lib/bancos.js`).
- Conector da API do banco escrito antes da documentação oficial (precisa de ajuste, ver pendências).

**Sistema do cliente (IXC)**
- Sistema do cliente selecionável; IXC homologado: grava o link e anexa o PDF na fatura, baixa pela rota
  oficial, acompanha fatura alterada, cancelada ou paga por fora, e-mail com o PDF pelo servidor do provedor.
- Roteiro de teste em `pagamentos/ROTEIRO-TESTE-IXC.md`.

**Conformidade**
- Monitoramento de PLD (prevenção à lavagem de dinheiro), processo completo da LGPD (aviso de privacidade,
  canal do titular), auditoria, permissões por função, autenticação em duas etapas.

**Backoffice e Área do Cliente**
- Tela Resultado (lucro real: custos do banco, despesas, impostos), CRM de abertura de conta (funil,
  proposta com tarifas e limites), relatórios, conciliação.
- Varredura e inspeção visual de todas as telas, no computador e no celular, com correções.

**Site, abertura de conta e acesso**
- Site público `payax.com.br`, abertura de conta por formulário com análise no Backoffice, SMS com o
  protocolo, ativação de acesso em `acesso.payax.com.br`.
- Ícone da PAY AX para a Tela de Início do celular (iPhone e Android) em todos os endereços.

**Servidor e segurança**
- Instalador para servidor com HestiaCP, verificação automática, cópias de segurança cifradas.
- TLS 1.2 e 1.3 apenas, HSTS, cabeçalhos de segurança, CSP restrita.
- Certificado OV: pedido, validação de domínio e de organização, instalação e proteção nos scripts.

**App nas lojas (16/12/2026)**
- `pagamentos/app/`: as telas de `cliente/` e `comum/` empacotadas com o Capacitor 9 (Node 24 para os comandos
  do Capacitor). A API aceita o app pelas origens em `PAYAX_APP_ORIGENS`. Compilação na nuvem pelo
  `codemagic.yaml` na raiz do repositório. Mudança nas telas só chega ao app numa versão nova nas lojas.

**Pesquisa e material comercial**
- Relatórios em `pesquisa/reports/`: "Boleto PAY AX no IXC" e "Terceiro habilitador no convênio".
- Apresentação em slides da PAY AX e do site (publicada à parte; faltam os valores das tarifas e o contato
  comercial, que o dono vai informar).

## Situação e pendências

A lista viva fica em `pagamentos/PENDENCIAS.md`. Resumo em 10/12/2026:

**Webhook do banco**
- Certificado OV instalado no servidor em 09/12/2026 e, do lado do banco, em 10/12/2026 ("Certificado
  instalado, favor seguir com a validação"). Falta a validação: receber de verdade um aviso do banco, o que
  depende da API ligada (ver abaixo).

**API do banco (integração automática)**
- Faltam: assinaturas de Produção aprovadas no portal do banco, credenciais de Produção (Client ID e
  Client Secret), certificado e-CNPJ A1 da empresa e os manuais dos produtos.
- O código ainda usa a autenticação antiga (`/auth/server/v1.1/token`); a documentação nova pede mTLS em
  `/auth/server-mtls/v2/token`. Ajustar em `pagamentos/server/lib/bradesco.js` e testar no ambiente de
  testes do banco antes de ligar em produção.

**Faturar já, sem a API**
- O caminho por arquivo funciona sem API, A1 nem webhook: Backoffice → Conciliação → gerar e baixar a
  remessa → enviar no internet banking do banco → no dia útil seguinte, baixar o retorno e enviar ao sistema.
- Ainda não foi registrado nenhum boleto real. O primeiro teste combinado é um boleto de R$ 10,00.
- Sem a API, a confirmação automática de pagamento por Pix e o repasse automático não acontecem: começar
  com boleto comum.

**Para o próximo pacote** (detalhes em `PENDENCIAS.md`)
- Remessa: registro Tipo 7 (endereço do beneficiário final) e alertas para rejeições específicas.
- Ajustes de endereço no PDF, WhatsApp com o PDF, página de 2ª via, contatos de atendimento no site.

**Testes**
- Em 10/12/2026: 339 de 347 passam. Os 8 que falham são do ciclo de arquivos em `test/cnab.test.js` e
  falham porque usam vencimentos fixos (05 a 07/12/2026) que já passaram; com o relógio em 01/12/2026 o
  arquivo passa inteiro. Não é defeito do sistema.
- Outros testes também usam datas fixas de dezembro de 2026 e vão falhar conforme elas passarem. Falta
  trocar essas datas por datas calculadas a partir do dia do teste.

## Onde ler mais

- `pagamentos/README.md`: como o dinheiro se move, preços, rateio, áreas do sistema.
- `pagamentos/implantacao/LEIA-ME.md`: opções de hospedagem, instalação, cópias, certificado.
- `pagamentos/PENDENCIAS.md`: o que falta, por assunto.
- `pagamentos/ROTEIRO-TESTE-IXC.md`: teste da integração com o sistema do cliente.
