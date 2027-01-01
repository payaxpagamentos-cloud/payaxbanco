# PAY AX Pagamentos — Documentação técnica

Como o sistema foi construído: linguagens, tecnologias, organização do código, banco de dados, segurança,
integrações, testes, instalação e app. Situação em 01/01/2027.

Para o funcionamento do negócio (como o dinheiro se move, preços, rateio), ver `README.md`. Para a instalação
no servidor, ver `implantacao/LEIA-ME.md`. Para acessar o sistema, ver `ACESSO.md`.

---

## 1. Resumo

| Item | Escolha |
|---|---|
| Linguagem | **JavaScript** em todo o sistema (servidor, telas e app) |
| Servidor | **Node.js 22** (módulos CommonJS) com **Express 5** |
| Banco de dados | **SQLite**, pelo módulo nativo `node:sqlite` do Node (um arquivo, sem servidor de banco separado) |
| Telas | HTML, CSS e JavaScript puro (módulos ES), **sem framework** e **sem etapa de compilação** |
| Testes | `node:test`, o executor de testes nativo do Node |
| App de celular | **Capacitor 9** (iPhone e Android), reaproveitando as telas da Área do Cliente |
| Servidor de produção | Linux com painel **HestiaCP** e **nginx** na frente; o sistema roda como serviço `systemd` |
| Dinheiro | Sempre em **centavos inteiros**; nunca ponto flutuante |

Dependências do servidor (só quatro, de propósito):

| Pacote | Para quê |
|---|---|
| `express` 5 | Rotas HTTP |
| `pdfkit` | Boleto em PDF |
| `qrcode` | QR Code do Pix no Bolepix |
| `nodemailer` | E-mail com o boleto (pelo servidor de e-mail do próprio cliente) |

Todo o resto (criptografia, duas etapas, CNAB, código de barras, linha digitável, agendador de rotinas, cópias
de segurança) é código próprio sobre os módulos nativos do Node (`node:crypto`, `node:sqlite`, `node:https`,
`node:fs`).

## 2. Tamanho do código

Linhas por área (arquivos de código e configuração, sem bibliotecas de terceiros):

| Área | Pasta | Linhas |
|---|---|---|
| Servidor e regras de negócio | `server/` | ~13.200 |
| Backoffice | `public/` | ~3.500 |
| Arquivos comuns (estilos, ícones, utilidades de tela) | `comum/` | ~2.100 |
| Área do Cliente | `cliente/` | ~900 |
| Site público | `site/` | ~830 |
| Ativação de acesso | `acesso/` | ~290 |
| App de celular (montagem e parte nativa) | `app/` | ~1.100 |
| Instalação e operação do servidor | `implantacao/` | ~1.450 |
| Testes automáticos | `test/` | ~5.100 |

## 3. Arquitetura

Um único processo Node atende tudo. O endereço pedido (cabeçalho `Host`) decide o que é servido:

| Endereço | O que atende |
|---|---|
| `pagamentos.payax.com.br` | Backoffice (equipe PAY AX), API e aviso de pagamento do banco (webhook) |
| `payax.com.br` e `www.payax.com.br` | Site público; Área do Cliente em `/cliente` |
| `acesso.payax.com.br` | Ativação do primeiro acesso |

```
Internet ──HTTPS──> nginx (HestiaCP) ──HTTP 127.0.0.1──> Node (Express)
                                                           ├─ rotas por endereço (server/app.js)
                                                           ├─ regras de negócio (server/lib/)
                                                           ├─ SQLite (arquivo único)
                                                           └─ rotinas a cada 15 min (server/lib/rotinas.js)
```

- O Node escuta **só em 127.0.0.1**: de fora, só se chega pelo nginx, com HTTPS.
- As telas são arquivos estáticos que conversam com a API em JSON.
- As sessões do Backoffice e da Área do Cliente usam tokens diferentes, que não valem um no outro.
- As rotinas automáticas (repasses, baixas e importação no sistema do cliente, remessa, cópias de segurança,
  conferências) rodam dentro do mesmo processo, a cada 15 minutos.

## 4. Organização das pastas

| Pasta | Conteúdo |
|---|---|
| `server/index.js` | Ponto de entrada: abre o banco, aplica migrações, sobe o servidor e as rotinas |
| `server/app.js` | Montagem do Express: cabeçalhos de segurança, rotas por endereço, arquivos estáticos |
| `server/config.js` | Toda a configuração, lida de variáveis de ambiente |
| `server/db.js` | Esquema do banco e as **28 migrações** numeradas |
| `server/auth.js` | Login, sessão, duas etapas, permissões por perfil |
| `server/routes/` | Rotas da API (20 arquivos: boletos, clientes, repasses, conciliação, integrações, LGPD, PLD…) |
| `server/lib/` | Regras de negócio (43 módulos, ver seção 5) |
| `public/` | Backoffice: `index.html`, `js/app.js` e uma tela por arquivo em `js/telas/` |
| `cliente/` | Área do Cliente, no mesmo formato |
| `site/` | Site público e formulário de abertura de conta |
| `acesso/` | Página de ativação do primeiro acesso |
| `comum/` | Estilos, ícones, marca e utilidades de tela compartilhadas |
| `app/` | App de celular (Capacitor): projeto Android, projeto iOS, ícones, fotos das lojas, guia |
| `implantacao/` | Scripts de instalação, verificação, certificado e empacotamento |
| `test/` | Testes automáticos e simuladores (banco, sistema do cliente, retornos) |

## 5. Módulos de negócio (`server/lib/`)

| Assunto | Módulos |
|---|---|
| Boletos | `boletos.js` (emissão, baixa, liquidação), `codigobarras.js` e `febraban.js` (código de barras e linha digitável), `boletoPdf.js` e `impressao.js` (PDF), `linkBoleto.js` (link assinado do PDF), `logo.js` |
| Banco | `bancos.js` (estrutura para vários bancos), `bradesco.js` (conector: simulador, arquivo e API), `cnab400.js` e `arquivosBanco.js` (remessa e retorno), `pix.js` |
| Dinheiro | `razao.js` (registro de movimentos por cliente), `repasses.js` (repasse automático e manual), `precos.js` (tarifas com vigência), `contaDestino.js`, `contaInterna.js`, `resultado.js` (lucro real) |
| Sistema do cliente | `ixc.js` (IXC Provedor), `sincronismo.js`, `entrega.js` (link, PDF e e-mail na fatura) |
| Abertura e acesso | `abertura.js`, `ativacao.js`, `sms.js`, `email.js` |
| Conformidade | `pld.js` (prevenção à lavagem de dinheiro), `lgpd.js`, `conformidade.js`, `auditoria.js` |
| Segurança | `senha.js`, `totp.js` e `doisfatores.js` (duas etapas), `cripto.js`, `permissoes.js`, `limitador.js` |
| Operação | `rotinas.js`, `backup.js`, `consultas.js` e `consultaDados.js` (CEP e CNPJ), `datas.js`, `validacao.js`, `http.js`, `erros.js` |

## 6. Banco de dados

- **SQLite** em arquivo único (em produção, dentro de `/var/lib/payax/`), modo WAL, chaves
  estrangeiras ligadas.
- O esquema evolui por **migrações numeradas** em `server/db.js`, aplicadas sozinhas ao iniciar ou com
  `npm run migrar`. Cada migração roda numa transação: se falhar, nada muda.
- Principais tabelas:

| Grupo | Tabelas |
|---|---|
| Clientes e acesso | `clientes`, `usuarios` (equipe), `usuarios_cliente`, `ativacoes_acesso`, `contas_internas` |
| Cobrança | `boletos`, `remessas`, `retornos`, `eventos_banco`, `contas_bancarias` |
| Dinheiro | `lancamentos` (registro de movimentos), `repasses`, `precos`, `despesas` |
| Integrações | `integracoes` (credenciais cifradas), `sincronismos`, `emails_enviados`, `sms_mensagens` |
| Abertura de conta | `solicitacoes_abertura`, `abertura_interacoes` |
| Conformidade | `auditoria`, `pld_alertas`, `pld_declaracoes`, `lgpd_pedidos`, `lgpd_incidentes`, `conformidade_acompanhamento` |
| Operação | `backups`, `parametros`, `idempotencia`, `consultas_cache`, `migracoes` |

- Cópias de segurança automáticas a cada 12 horas, conferidas depois de geradas (`server/lib/backup.js`),
  guardadas no próprio servidor. O instalador também sabe mandar cópias para fora (armazenamento privado e
  cifrado na nuvem), mas em produção isso está **desligado** (instalado com `--sem-copia-externa`): vale ligar,
  porque a cópia dentro do servidor não protege contra a perda da máquina.

## 7. Segurança

| Item | Como é feito |
|---|---|
| Senhas | `scrypt` com sal aleatório por senha; comparação em tempo constante |
| Duas etapas | Código de 6 dígitos (TOTP, padrão dos aplicativos autenticadores) |
| Credenciais do banco e dos sistemas dos clientes | Cifradas no banco de dados com **AES-256-GCM**; nunca voltam para a tela |
| Sessões e links do boleto | Assinados com HMAC-SHA256 |
| Permissões | Por perfil: equipe (administrador, financeiro, operação, consulta) e cliente (administrador, operador, consulta) |
| Transporte | Só HTTPS, TLS 1.2 e 1.3, HSTS; certificado OV próprio no endereço do sistema |
| Navegador | Política de conteúdo restrita (CSP), cabeçalhos de segurança, sem scripts de terceiros |
| Abuso | Limite de tentativas no login, na abertura de conta e na ativação |
| Repetição | Chave de idempotência nas operações que movem dinheiro (o mesmo pedido não vale duas vezes) |
| Rastreabilidade | Auditoria de toda ação relevante, com quem, quando e o que mudou |

Segredos (senhas, tokens, chaves) **não ficam no código**: entram pelas telas do sistema ou pelo arquivo de
ambiente do servidor (`/etc/payax/pagamentos.env`).

## 8. Integrações

| Com quem | Como |
|---|---|
| Banco parceiro — cobrança | **Arquivo CNAB 400** (remessa e retorno, funcionando hoje) e **API** (conector pronto, aguardando as credenciais de produção e a autenticação nova por mTLS) |
| Banco parceiro — aviso de pagamento | Webhook em `pagamentos.payax.com.br`, com certificado OV |
| Banco parceiro — repasse | Pix pela API quando ligada; até lá, repasse manual registrado no Backoffice |
| IXC Provedor (sistema do cliente) | API do IXC: importa títulos, grava o link e o PDF na fatura, dá baixa pela rota oficial, acompanha alterações |
| CEP e CNPJ | Serviços públicos de consulta, com cache |
| SMS | Provedor configurável, para protocolo da abertura de conta e ativação |
| E-mail | Pelo servidor de e-mail do cliente (o boleto sai com o nome dele) |

## 9. Testes

- Executor nativo do Node (`node:test`), sem bibliotecas extras. Comando: `npm test`.
- Cada teste sobe o sistema inteiro com um banco em memória e conversa com ele pela API, como as telas fazem.
- Simuladores no lugar do banco, do IXC e dos arquivos de retorno (`test/*-falso.js`).
- 346 testes. Parte deles usa datas fixas de dezembro de 2026 e falha depois que essas datas passam; não é
  defeito do sistema (pendência: trocar por datas calculadas).

## 10. Instalação e operação

- `npm run empacotar` gera `dist/payax-pagamentos-AAAAMMDD-HHMM.tar.gz`.
- `implantacao/instalar.sh` instala no servidor com HestiaCP: cria o usuário do sistema, o serviço
  `payax-pagamentos`, o modelo de proxy do nginx, os certificados (Let's Encrypt no site e na ativação; o OV
  do endereço do sistema é preservado) e roda `implantacao/verificar.sh` no fim.
- `implantacao/verificar.sh`: confere DNS, HTTPS, certificado, TLS, CAA e avisa a renovação do certificado.
- `implantacao/certificado.sh`: instala o certificado OV com conferência e volta atrás se falhar.
- Há também um `Dockerfile` (imagem `node:22-slim`) para quem preferir contêiner.

## 11. App de celular (`app/`)

- **Capacitor 9**: as telas da Área do Cliente rodam dentro do app, que chama a mesma API do site.
- Partes nativas: abrir PDF e links, salvar e compartilhar arquivos, botão voltar do Android, barra de status,
  tela de abertura e **desbloqueio por biometria** (Face ID, digital).
- Android: projeto Gradle (`app/android`). iOS: projeto Xcode (`app/ios`).
- Compilação na nuvem pelo `codemagic.yaml` (o iOS exige Mac). Passo a passo das lojas em `app/LEIA-ME.md`.
- Mudança nas telas só chega ao app numa versão nova publicada nas lojas.

## 12. Comandos

```bash
npm ci            # instalar dependências
npm run dev       # servidor local com recarga automática
npm test          # todos os testes
npm run demo      # dados de demonstração
npm run migrar    # aplicar migrações do banco
npm run empacotar # pacote de instalação
```

Requisito: Node.js 22.13 ou mais novo (o app usa Node 24 para os comandos do Capacitor).
