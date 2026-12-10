# Ficou Marcado — guia do projeto

Sistema de agendamento e gestão para **salões de beleza e barbearias** (SaaS multi-clientes), com robô de agendamento
pelo WhatsApp (Evolution API), painel master da plataforma e site de vendas. Tudo nesta pasta (`salao/`).

O `README.md` descreve as telas e os recursos em detalhe. Este arquivo serve de contexto rápido: como o projeto é
organizado, as regras que valem sempre e o histórico do que já foi feito.

## Regras que valem sempre

- **Marca**: Grafite `#172B29`, Menta `#36D6A8`, Marfim `#F6F7F2`, Névoa `#DDE7E1`. Fonte Manrope. **Nada de roxo.**
  Visual de vidro (glassmorphism): fundo translúcido, `backdrop-filter: blur`, borda branca fina.
- **Não usar nome de salão real** na apresentação do sistema (os exemplos são fictícios: Studio Glamour, Barbearia Navalha).
- **Contato**: só "Gisele Almeida, Telefone e WhatsApp: (11) 94335-5979". **Não colocar e-mail de contato.**
- Textos para o usuário em **português do Brasil**, simples e diretos.
- **Janelas (modais) só fecham pelo X ou por Cancelar/Voltar**: nunca ao clicar fora nem com Esc.
- **Senhas e chaves nunca vão para o código nem para o chat**: ficam no `.env` do servidor e em `/root/ficoumarcado-acesso.txt`.
- Antes de entregar uma mudança visual: tirar print com Playwright em notebook baixo (1264×475, 1366×620), desktop (1920×960)
  e celular (390×844). A tela não pode exigir rolagem para ver o principal.
- Rodar `npm test` antes de cada commit (hoje: 24 testes passando).

## Como rodar

```bash
npm install            # só o express
npm start              # http://localhost:3400  (PORT muda a porta)
npm test               # testes (node:test), usam banco temporário
npm run seed           # dados de demonstração
npm run instalador     # gera dist/instalar-ficoumarcado.sh (instalador de um arquivo só)
```

Requer **Node 22.13+** (usa `node:sqlite`, sem dependências nativas).

## Estrutura

```
server/
  index.js, app.js, api.js     entrada, Express 5, rotas /api
  db.js, seed.js, auth.js      banco do salão (SQLite), dados de exemplo, sessão/token
  routes/                      agenda, cadastros, financeiro, whatsapp, webhook, benefícios, sistema, auth
  lib/                         agenda, encaixes, robô do WhatsApp, Evolution, lembretes, limitador de login, datas…
  master/                      painel master (plataforma):
    db.js                      master.db: salões, usuários master (papel master|administrador), mensalidades,
                               lancamentos (financeiro), planos_plataforma, login_falhas, ips_bloqueados
    api.js                     rotas /api/master/* (soMaster = só o papel master); salão demo
    saloes.js, cobranca.js     gerenciador dos bancos por salão; mensalidades e suspensão automática
    financeiro.js, planos.js   lançamentos e resumo do mês; catálogo de planos e serviços adicionais
    atualizar.js               atualização pelo painel (upload do instalador .sh ou .zip)
    servidor.js                Segurança: situação da máquina, domínio/HTTPS, bloqueio de IP, backups, reinício
public/                        app (SPA sem build): index.html, css/salao.css, js/app.js, js/ui.js, js/api.js, js/paginas/*
site/                          site de vendas estático (ficoumarcado.com.br): index.html, site.css, site.js, img/
scripts/                       gerar-instalador.sh, instalar-cabecalho.sh, instalar-evolution.sh, empacotar.js
test/                          testes (helpers.js cria SALAO_DADOS temporário)
```

**Dados**: `data/master.db` + `data/saloes/<id>.db` (um banco por salão; um salão nunca vê o outro). Backups em `data/backups`.
O login é único: o e-mail decide se a pessoa é do master ou de qual salão.

## Produção

- **Servidor**: VPS Hostinger (Ubuntu 22.04), IP `189.12.109.71`.
- **DNS** (registro.br): `@`, `www` e `app` → tipo A → `189.12.109.71`. Já propagado.
- **HTTPS** pelo Caddy (certificado automático), funcionando:
  - `https://ficoumarcado.com.br` → site (pasta `/var/www/ficoumarcado`);
  - `https://app.ficoumarcado.com.br` → sistema (Node na porta 3400, serviço systemd `ficoumarcado`);
  - sem domínio: `http://189.12.109.71` (sistema) e `http://189.12.109.71:8080` (site).
- **Evolution API** no mesmo servidor, via Docker (`scripts/instalar-evolution.sh`): imagem `evoapicloud/evolution-api` (v2.3.7),
  Postgres 15 em 127.0.0.1:5433 e Evolution em 127.0.0.1:8081. O instalador já grava URL e chave na configuração do master;
  cada salão só lê o QR Code (instância `fm-<salão>`).
- **Senha do master e chaves**: em `/root/ficoumarcado-acesso.txt` e no `.env` (`/opt/ficoumarcado/sistema/.env`). Nunca no Git.
- O serviço roda com `ProtectSystem=full` e `ReadWritePaths=data`. Por isso a atualização copia arquivos em vez de usar `rename`
  (erro EXDEV entre pontos de montagem).

### Atualizar o servidor

1. `npm run instalador` e depois zipar **só** `dist/instalar-ficoumarcado.sh` em `ficoumarcado-atualizacao.zip`.
2. No painel master: **Configuração → Segurança → Atualizar o sistema**, enviar o zip. Atualiza sistema e site, guarda as
   3 últimas versões em `.versoes` e volta sozinho se a cópia falhar. O serviço reinicia em uns 30 s.
3. Pelo terminal (primeira instalação): `bash instalar-ficoumarcado.sh` (o pacote `ficoumarcado-instalador.zip` também traz
   `instalar-evolution.sh` e o `LEIA-ME.txt`).

## Painel master (resumo)

Menu: **Salões**, **Financeiro**, **Planos e serviços**, **Configuração**.
- **Salões**: criar, editar, suspender, reativar, cancelar, acessar como suporte (o botão "Voltar ao painel master" fica no fim
  do menu, e não aparece para quem entra com o login da demo), nova senha de usuário, botão **Salão demo**.
- **Financeiro**: visão geral do mês, lançamentos (entradas e saídas) e a aba **Mensalidades** (receber, isentar, estornar,
  cobrar pelo WhatsApp, suspensão automática).
- **Planos e serviços**: catálogo de planos e adicionais; a mensalidade do salão é a soma do plano com os adicionais e pode ser editada.
- **Configuração** (só o papel **master**): WhatsApp e suporte, Usuários (papel Master ou Administrador), Histórico e
  **Segurança** (Servidor, Acessos e bloqueios, Backups, Atualizar o sistema).
- **Administrador da plataforma**: vê tudo, menos Configuração, criação de planos e atualização.
- **Proteção de login**: 10 senhas erradas em 15 min bloqueiam o IP por 1 h. Desbloqueio em Segurança. O master não consegue bloquear o próprio IP.
- **Backup automático** diário (`VACUUM INTO` de todos os bancos em `.tar.gz`, guarda 7). Baixar um backup pede a senha.

## Salão Demo

Criado pelo botão **Salão demo** no painel master: salão "Salão Demo" com dados de exemplo e mensalidade zero. O login da demo
(e-mail `demo@ficoumarcado.com.br`, senha em `DEMO_ACESSO` em `server/master/api.js`) é para mandar a clientes interessados.
O login é compartilhado, então não se conecta o WhatsApp de verdade nele.

## Histórico do que foi feito

**01/12/2026: base do sistema**
- Agenda do dia e por profissional, comanda com baixa (desconto, pagamento dividido, troco), caixa, comissões e relatórios.
- Robô de agendamento pelo WhatsApp (Evolution API) com simulador. A confirmação do robô diz "✅ Ficou marcado!".
- Módulos opcionais: fidelidade (pontos e recompensas) e planos de assinatura (clube mensal).
- Identidade visual Ficou Marcado (sem roxo) e tela de Atendimento para o balcão.
- Multi-clientes com painel master (um banco por salão, login único, modo suporte, Evolution central) e mensalidades.
- Site de vendas com carrossel (salão, barbearia, criação de identidade visual), preços e dúvidas.

**05/12/2026**
- Encaixe pedido pelo WhatsApp, com aprovação no painel, e falta automática por tolerância.

**07/12/2026: instalação e painel master completo**
- Instalador de um arquivo só (site + sistema + Caddy com HTTPS + systemd), mantendo o acesso pelo IP.
- Painel master: Plataforma virou Configuração; Financeiro (com Mensalidades como aba); Planos e serviços como item próprio
  do menu; papel Administrador; atualização do sistema pelo celular.
- Salão demo; janelas que só fecham pelo X; sem cursor piscando na tela; instalador da Evolution (escolhe a tag estável disponível).
- Zoom de 85% em notebooks de tela baixa; login centralizado no celular; ícone de app para a tela inicial (PWA).
- Correções da atualização pelo painel: escolhe o instalador certo dentro do zip; cópia em vez de rename (EXDEV), com
  backup e volta automática.
- Segurança (só master, dentro de Configuração): servidor, domínio/HTTPS, bloqueio automático de IP, backups, reinício.
- Modo suporte sem a faixa grande no topo; "Voltar ao painel master" no fim do menu.

**09/12/2026**
- DNS criado no registro.br e propagado. HTTPS emitido pelo Caddy.
- Instagram @ficoumarcadoapp montado: bio, categoria Software e legendas dos primeiros posts (barbearia, salão, gestão, comissões).

**10/12/2026: nitidez e telas baixas**
- Login: o lado esquerdo deixou de ser uma imagem com texto embutido (ficava borrada). Agora é uma foto de salão em alta resolução
  (`public/img/login-fundo.webp`) com logo, título e o cartão "Próximo atendimento" em HTML, com efeito vidro. Layout simétrico
  (duas colunas iguais); no celular fica só o cartão de login.
- Site: o topo cabe na altura da tela (inclusive em notebook com zoom de 150% e cerca de 475px úteis), com colunas iguais,
  molduras de vidro nas fotos, fotos novas em alta resolução e imagens das seções carregando junto com a página.

## Pendências e ideias

- Política de privacidade e termos de uso (LGPD): recomendado antes de vender.
- Cobrança automática por PIX das mensalidades (hoje o pagamento só é registrado).
- Restaurar backup pelo painel (hoje só cria e baixa).
- Recuperação de senha por e-mail; página de agendamento online para o cliente final.
- Botão "recriar demo" ou uma demo por cliente.
- Testar o QR Code do WhatsApp e o robô de verdade no servidor; trocar a senha do master.
- Número de WhatsApp exclusivo da empresa: quando existir, atualizar o contato no sistema, no site e no Instagram.
