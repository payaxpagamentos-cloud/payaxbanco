# Manager Security

Scanner de segurança para **quem desenvolve com IA** (Lovable, Bolt, Cursor, v0…) e para **provedores de internet**.
Acha a falha, **prova** que ela existe, **explica em português claro**, entrega a **correção pronta para colar** — e ainda
coloca um **escudo** (WAF / Cloudflare for SaaS white-label) na frente do sistema do cliente.

Servidor próprio em Node.js, banco SQLite embutido (`node:sqlite`), sem etapa de build. Publica em `/security`.

---

## Por que ele é diferente

1. **Prova de exploração.** Não lista "possível vulnerabilidade": baixa o arquivo, lê a tabela, mostra a credencial
   mascarada. Cada achado é marcado como **Comprovado** (confirmado com evidência) ou **Indício** (precisa confirmar).
2. **IA que filtra, explica e corrige.** A camada de IA (Claude) descarta falso positivo, explica em linguagem de dono
   de negócio e escreve o passo a passo da correção. Sem chave de IA, o painel usa o **catálogo próprio** em português.
3. **Credenciais expostas.** Procura chaves de OpenAI, Anthropic, Stripe, AWS, Supabase (`anon`/`service_role`), strings
   de conexão de banco etc. no JS do site, em `.env` e `.git` expostos. **Segredos nunca são guardados por inteiro** —
   só mascarados e com o hash SHA-256.
4. **Enxerga além do escudo.** Detecta exposição da origem por trás do Cloudflare (CF-origin), cabeçalhos, TLS, portas.
   Inclui **tomada de subdomínio** (CNAME órfão apontando para GitHub Pages, Heroku, S3, Netlify etc. sem recurso
   publicado): comprovável lendo a página de "recurso não reivindicado" do provedor, sem reivindicar nada.
5. **Checagens específicas de ISP.** Painéis e serviços comuns de provedor (IXC, MikroTik, OLT etc.).
6. **Análise profunda (laudo).** Depois que o scan acha a vulnerabilidade, o analista "entra" nela: examina o **banco**
   e o **código** reais do sistema, confirma o que está errado e gera um **laudo pronto para enviar ao cliente**.
7. **Resiliência a sobrecarga (DoS) — sem atacar.** Mede a **exposição** a um pico de acessos: falta de limite de
   requisições e resposta pesada/sem cache. **Nunca gera carga nem derrota o site** — a ausência de limite é *indício*,
   nunca comprovada (prová-la exigiria sobrecarregar de verdade, o que a ferramenta recusa). A sonda leve que só
   *confirma* a existência de um limite roda apenas no teste **ativo** — logo, dentro da janela autorizada (madrugada).
8. **Dependências vulneráveis (SCA) — feito para apps gerados por IA.** Sistemas criados com Claude Code, Lovable, Bolt
   ou Cursor acumulam bibliotecas antigas que ninguém revisou. Sem acesso ao repositório, o scan extrai as versões do
   que é público — **manifestos expostos** (`package.json`, `package-lock.json`, `composer.lock`, `requirements.txt`),
   **banners de versão no bundle** e **nomes de arquivo versionados** — e cruza com a base pública **OSV.dev** (CVE/GHSA).
   Versão exata (lockfile/banner) vira achado **comprovado**; faixa do `package.json`, **indício**.

---

## A camada legal/ética é obrigatória

Nenhum scan roda sem as duas provas abaixo. Isto é o que separa a ferramenta de um ataque.

- **Prova de que o domínio é do cliente** (antes de qualquer teste): um registro TXT
  `_manager-security.<host>` ou um arquivo em `/.well-known/manager-security.txt`. **Sem isso, nenhum scan roda.**
  A verificação vale por 90 dias (configurável) e precisa ser refeita depois.
- **Autorização registrada** (o contrato): quem assinou, quais alvos, de quando até quando, em que intensidade e janela.
  Dois níveis:
  - **Passivo** — só leitura (GET identificados como `ManagerSecurity/1.0`), seguro em produção.
  - **Ativo** — tenta login/injeções; **exige contrato assinado** (referência ou SHA-256 do documento) e respeita a janela horária.
- **Tudo é registrado** (auditoria): quem autorizou, o que foi testado, quando. A fila reconfere a autorização na hora de
  iniciar — uma autorização revogada cancela o scan que esperava.

Encontrar credenciais expostas é legítimo (é leitura do que já está público). Proteção contra SSRF: por padrão só alvos
públicos são aceitos (`SECURITY_ALVO_REDE_INTERNA=0`).

---

## Escudo (proteção white-label para vender ao cliente)

O "ambiente transparente" do cliente, em dois níveis:

- **Nível 1 — proxy próprio (Caddy).** HTTPS automático, **WAF OWASP CRS** (Coraza), limite de requisições e de tentativas
  de login, cabeçalhos de segurança. O painel gera o **Caddyfile** completo e as **regras de firewall** (ufw / iptables /
  MikroTik) que fazem a origem só aceitar tráfego do escudo — escondendo o IP real.
- **Nível 2 — Cloudflare for SaaS.** Os domínios dos clientes entram como *custom hostnames* na sua zona (white-label):
  **100 hostnames grátis, depois US$ 0,10 por hostname/mês**. O painel cria o hostname, devolve os registros DNS para o
  cliente apontar, acompanha o certificado e estima o custo. O Caddy pede o certificado sob demanda só para hostnames ativos.

---

## Como executar

Requer **Node.js 22.13+** (usa o `node:sqlite`). Nenhuma dependência de build.

```bash
cd security
cp .env.exemplo .env      # gere os segredos (ver abaixo) e ajuste
npm install               # express; @anthropic-ai/sdk é opcional
npm start                 # painel em http://localhost:3600/
```

Primeiro acesso: o admin e a organização são criados a partir do `.env`
(`SECURITY_ADMIN_EMAIL` / `SECURITY_ADMIN_SENHA`). Sem `.env`, o padrão de desenvolvimento é
`admin@managersecurity.local` / `admin12345`.

Gere os segredos:

```bash
openssl rand -hex 32      # SECURITY_SECRET (mín. 32)
openssl rand -hex 32      # SECURITY_CHAVE_CREDENCIAIS (64 hex = 32 bytes)
```

Outros comandos:

```bash
npm run dev     # recarrega ao salvar
npm run demo    # cria uma organização de demonstração (demo@managersecurity.local / demo12345)
npm test        # testes de ponta a ponta (site falso, sem acesso externo)
```

### Docker

```bash
docker build -t manager-security security/
docker run -p 3600:3600 --env-file security/.env -v ms-data:/app/data manager-security
```

---

## Configuração

Todas as variáveis em `.env.exemplo`. As principais:

| Variável | Para quê |
|---|---|
| `SECURITY_SECRET` | Assina os tokens de sessão (obrigatória em produção, mín. 32). |
| `SECURITY_CHAVE_CREDENCIAIS` | Cifra credenciais no banco, ex.: token do Cloudflare (64 hex). |
| `SECURITY_ADMIN_EMAIL` / `SECURITY_ADMIN_SENHA` | Admin inicial (senha mín. 12 em produção). |
| `SECURITY_DADOS` / `SECURITY_DB` | Pasta/arquivo do banco SQLite. |
| `SECURITY_BASE_PATH` | Caminho de publicação (ex.: `/security`). |
| `SECURITY_ALVO_REDE_INTERNA` | `1` libera alvos internos; padrão `0` (anti-SSRF). |
| `ANTHROPIC_API_KEY` | Liga a IA (Claude). Sem ela, usa o catálogo próprio. |
| `SECURITY_IA_MODELO` / `SECURITY_IA_ESFORCO` | Modelo (`claude-opus-5-5`) e esforço da IA. |
| `SECURITY_NUCLEI` | Caminho do executável do Nuclei (opcional). |
| `SECURITY_CLOUDFLARE_API` / `SECURITY_URL_INTERNA` | Escudo: API do Cloudflare e endereço interno do painel. |

### O que depende de terceiros (não incluído)

- **Chave da Anthropic** para a IA (opcional — há catálogo próprio).
- **Nuclei** (ProjectDiscovery), se quiser os modelos dele além das verificações próprias.
- **Conta Cloudflare** com for SaaS, para o escudo nível 2.
- **Servidor com Caddy** (módulos `coraza-caddy` + `caddy-ratelimit`) para o escudo nível 1.

---

## Perfis

| Perfil | Pode |
|---|---|
| **Administrador** | Tudo: configurar escudo, registrar/revogar autorizações, gerir usuários e auditoria. |
| **Analista de segurança** | Cadastrar clientes/alvos, verificar domínio, rodar scans, triar achados, operar o escudo. |
| **Consulta** | Só visualizar. |

---

## Arquitetura

- **Backend** (`server/`): Express 5, CommonJS, `node:sqlite` (`DatabaseSync`), migrações versionadas, auditoria com
  request-id e idempotência por `Idempotency-Key`. Autenticação por token HMAC; permissões por perfil no servidor.
  - `motor/` — fila persistente, catálogo de verificações, detecção de segredos, análise profunda (`aprofundar.js`),
    integração com IA (`ia.js`) e com o Nuclei.
  - `lib/` — rede (anti-SSRF), verificação de domínio, autorização (o portão legal), escudo (Caddyfile/firewall),
    Cloudflare, GitHub (leitura do repositório), relatório HTML.
  - `routes/` — API REST sob `/api`.
- **Frontend** (`public/`): SPA em JavaScript puro (ES modules), sem build nem CDN (CSP restrita). Identidade visual
  do Manager Security (azul-marinho `#14263D`, dourado `#C6A66B`, bege `#DCD5C9`, off-white `#FAF9F6`).
- **Relatório**: HTML autocontido com a marca; imprimir → "Salvar como PDF" gera o laudo para o cliente.

A IA recebe apenas evidências mascaradas; o conteúdo do site vai dentro de `<dados>` como dado, nunca como instrução.
Isto cobre as verificações automáticas; não substitui um pentest manual completo.
