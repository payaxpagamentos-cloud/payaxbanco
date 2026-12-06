'use strict';

/*
 * Catálogo das verificações próprias: título, severidade padrão, explicação em português simples, risco e a correção pronta.
 * É a base do relatório quando a IA não está configurada e o ponto de partida que a IA refina para cada caso.
 */
const CADDY_CABECALHOS = `header {
  Strict-Transport-Security "max-age=31536000; includeSubDomains"
  X-Content-Type-Options "nosniff"
  X-Frame-Options "DENY"
  Referrer-Policy "strict-origin-when-cross-origin"
  Content-Security-Policy "default-src 'self'; frame-ancestors 'none'; base-uri 'self'"
  -Server
  -X-Powered-By
}`;
const NGINX_CABECALHOS = `add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Content-Security-Policy "default-src 'self'; frame-ancestors 'none'; base-uri 'self'" always;
server_tokens off;`;
const BLOQUEAR_ARQUIVOS = `# Caddy
@proibidos path /.env* /.git/* /*.sql /*.bak /*.zip /*.tar.gz /backup* /.DS_Store /docker-compose.yml /.npmrc
respond @proibidos 404

# Nginx
location ~ /\\.(?!well-known) { deny all; return 404; }
location ~* \\.(sql|bak|zip|tar\\.gz)$ { deny all; return 404; }`;
const FIREWALL_PORTA = (porta) => `# Linux (ufw): libere só para quem precisa (ex.: IP da VPN/escritório)
sudo ufw deny ${porta}/tcp
# ou: sudo ufw allow from 203.0.113.10 to any port ${porta} proto tcp

# MikroTik (RouterOS)
/ip firewall filter add chain=input protocol=tcp dst-port=${porta} src-address-list=!gerencia action=drop comment="Manager Security: fechar ${porta}"`;

const CATALOGO = {
  https_ausente: {
    titulo: 'O site aceita conexão sem HTTPS',
    severidade: 'alta',
    explicacao: 'O endereço http:// abre o site sem mandar o visitante para a versão segura (https://). Nessa conexão, senhas e dados viajam sem criptografia.',
    risco: 'Quem está na mesma rede (Wi-Fi público, provedor) pode ler ou alterar o que é enviado, inclusive login e senha.',
    correcao: `Redirecione todo o tráfego http para https.\n\n# Caddy: o redirecionamento é automático quando o site é declarado pelo domínio (sem "http://" na frente).\n\n# Nginx\nserver {\n  listen 80;\n  server_name exemplo.com.br;\n  return 301 https://$host$request_uri;\n}`,
  },
  tls_certificado: {
    titulo: 'Certificado HTTPS inválido ou perto de vencer',
    severidade: 'alta',
    explicacao: 'O certificado que prova a identidade do site está vencido, inválido ou vence em poucos dias.',
    risco: 'Navegadores mostram alerta de site inseguro, clientes desistem, e integrações (apps, APIs) param de funcionar.',
    correcao: 'Renove o certificado e automatize a renovação. O Caddy renova sozinho (Let\'s Encrypt). No Nginx, use o certbot com renovação automática:\n\nsudo certbot --nginx -d exemplo.com.br\nsudo systemctl enable --now certbot.timer',
  },
  tls_versao_antiga: {
    titulo: 'O servidor aceita versões antigas de TLS',
    severidade: 'media',
    explicacao: 'O servidor ainda aceita TLS 1.0 ou 1.1, versões com fraquezas conhecidas.',
    risco: 'Permite ataques que rebaixam a criptografia da conexão.',
    correcao: '# Caddy (padrão já é TLS 1.2+)\ntls {\n  protocols tls1.2 tls1.3\n}\n\n# Nginx\nssl_protocols TLSv1.2 TLSv1.3;',
  },
  hsts_ausente: {
    titulo: 'Falta o cabeçalho HSTS',
    severidade: 'media',
    explicacao: 'O site não avisa o navegador para usar sempre HTTPS. Na primeira visita por http, a conexão pode ser interceptada.',
    risco: 'Ataques de rebaixamento para http em redes públicas.',
    correcao: `# Caddy\nheader Strict-Transport-Security "max-age=31536000; includeSubDomains"\n\n# Nginx\nadd_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;`,
  },
  cabecalhos_ausentes: {
    titulo: 'Cabeçalhos de proteção do navegador ausentes',
    severidade: 'baixa',
    explicacao: 'Faltam cabeçalhos que mandam o navegador bloquear ataques comuns (site dentro de iframe de terceiros, scripts injetados, vazamento de endereço).',
    risco: 'Facilita clickjacking e reduz a defesa contra XSS.',
    correcao: `# Caddy\n${CADDY_CABECALHOS}\n\n# Nginx\n${NGINX_CABECALHOS}`,
  },
  versao_exposta: {
    titulo: 'Servidor mostra o nome e a versão do software',
    severidade: 'baixa',
    explicacao: 'As respostas dizem qual programa e versão rodam no servidor (ex.: nginx/1.18, PHP/7.4).',
    risco: 'Ajuda o atacante a escolher a falha conhecida daquela versão.',
    correcao: '# Caddy\nheader -Server\nheader -X-Powered-By\n\n# Nginx\nserver_tokens off;\n\n# PHP (php.ini)\nexpose_php = Off',
  },
  cookie_inseguro: {
    titulo: 'Cookie de sessão sem proteções',
    severidade: 'media',
    explicacao: 'O cookie de login é enviado sem as marcas Secure, HttpOnly ou SameSite.',
    risco: 'O cookie pode vazar por http, ser lido por um script injetado (XSS) ou usado em requisições forjadas (CSRF).',
    correcao: 'Ao criar o cookie de sessão, marque: Secure; HttpOnly; SameSite=Lax (ou Strict).\n\n// Express\nres.cookie("sessao", valor, { secure: true, httpOnly: true, sameSite: "lax" });',
  },
  cors_aberto: {
    titulo: 'CORS libera qualquer site a ler respostas com login',
    severidade: 'alta',
    explicacao: 'A API aceita pedidos de qualquer site e devolve a resposta junto com os cookies do usuário logado.',
    risco: 'Um site malicioso que o seu usuário abrir pode ler os dados dele na sua API.',
    correcao: 'Libere só os domínios do seu sistema e nunca reflita a origem recebida quando usar credenciais.\n\n// Express (cors)\napp.use(cors({ origin: ["https://app.exemplo.com.br"], credentials: true }));',
  },
  arquivo_exposto: {
    titulo: 'Arquivo sensível acessível publicamente',
    severidade: 'critica',
    explicacao: 'Um arquivo que deveria ficar só no servidor (configuração, .env, backup) pode ser baixado por qualquer pessoa.',
    risco: 'Senhas de banco, chaves de API e dados de clientes ficam expostos. É o "achei seu login" sem precisar de força bruta.',
    correcao: `1) Remova o arquivo da pasta pública.\n2) Troque TODAS as senhas e chaves que estavam nele (considere todas vazadas).\n3) Bloqueie esses caminhos no servidor:\n\n${BLOQUEAR_ARQUIVOS}`,
  },
  git_exposto: {
    titulo: 'Pasta .git publicada no site',
    severidade: 'critica',
    explicacao: 'A pasta .git, com todo o histórico do código, está acessível. Dá para baixar o código-fonte inteiro, inclusive senhas antigas que passaram pelo repositório.',
    risco: 'Vazamento do código e de credenciais do histórico.',
    correcao: `1) Apague a pasta .git do servidor (publique só os arquivos do build).\n2) Troque as credenciais que já estiveram no repositório.\n3) Bloqueie no servidor:\n\n${BLOQUEAR_ARQUIVOS}`,
  },
  listagem_diretorio: {
    titulo: 'Listagem de pastas ativada',
    severidade: 'media',
    explicacao: 'O servidor mostra a lista de arquivos de uma pasta, como um explorador de arquivos.',
    risco: 'Revela arquivos esquecidos (backups, uploads de clientes).',
    correcao: '# Caddy: não use "browse" no file_server.\n\n# Nginx\nautoindex off;\n\n# Apache (.htaccess)\nOptions -Indexes',
  },
  segredo_js: {
    titulo: 'Chave secreta exposta no código do site',
    severidade: 'critica',
    explicacao: 'Uma chave de API secreta está dentro do JavaScript que o navegador baixa. Qualquer visitante consegue copiá-la.',
    risco: 'Uso da sua conta no serviço (cobranças na OpenAI/Stripe, acesso ao banco, envio de e-mails em seu nome).',
    correcao: '1) Revogue a chave agora no painel do serviço e gere outra.\n2) Mova a chamada que usa a chave para o servidor (rota de API, Edge Function, Supabase Function): o navegador chama a sua rota, e só o servidor conhece a chave.\n3) No Lovable/Bolt/Cursor, guarde a chave em variáveis de ambiente do servidor (Secrets), nunca com prefixo público (VITE_, NEXT_PUBLIC_, REACT_APP_).',
  },
  supabase_service_role: {
    titulo: 'Chave service_role do Supabase exposta',
    severidade: 'critica',
    explicacao: 'A chave service_role ignora todas as regras de segurança do banco (RLS) e está no código do site.',
    risco: 'Qualquer pessoa pode ler, alterar e apagar todo o banco de dados.',
    correcao: '1) No Supabase: Project Settings → API → gere uma nova service_role (rotate) agora.\n2) Use no navegador só a chave "anon".\n3) Operações administrativas vão para Edge Functions, com a service_role guardada em Secrets.',
  },
  supabase_rls: {
    titulo: 'Banco Supabase legível sem login (RLS desligado)',
    severidade: 'critica',
    explicacao: 'Com a chave pública (anon) que está no site, foi possível ler registros de tabelas do banco sem estar logado.',
    risco: 'Vazamento de dados de clientes (LGPD). Se a escrita também estiver liberada, alteração e exclusão de dados.',
    correcao: 'Ative o RLS em cada tabela e crie políticas que limitem o acesso ao dono do registro:\n\nalter table public.TABELA enable row level security;\n\ncreate policy "dono lê" on public.TABELA\n  for select using (auth.uid() = user_id);\ncreate policy "dono altera" on public.TABELA\n  for update using (auth.uid() = user_id);',
  },
  firebase_aberto: {
    titulo: 'Banco Firebase aberto para leitura',
    severidade: 'critica',
    explicacao: 'As regras do Realtime Database permitem ler os dados sem login.',
    risco: 'Vazamento de toda a base.',
    correcao: 'No console do Firebase → Realtime Database → Regras:\n\n{\n  "rules": {\n    ".read": "auth != null",\n    ".write": "auth != null"\n  }\n}\n\nDepois, restrinja por usuário (ex.: "$uid === auth.uid").',
  },
  api_sem_login: {
    titulo: 'Rota de API respondeu dados sem login',
    severidade: 'media',
    explicacao: 'Uma rota de API usada pelo site devolveu dados sem nenhum login. Pode ser intencional (dados públicos) ou um esquecimento.',
    risco: 'Se os dados forem de clientes ou internos, qualquer pessoa pode copiá-los.',
    correcao: 'Confirme se a rota deve ser pública. Se não, exija o login no servidor antes de responder:\n\n// Express\napp.get("/api/clientes", exigirLogin, (req, res) => { ... });\n\n// Supabase Edge Function\nconst { data: { user } } = await supabase.auth.getUser(token);\nif (!user) return new Response("Não autorizado", { status: 401 });',
  },
  dependencia_vulneravel: {
    titulo: 'Dependência com vulnerabilidade conhecida',
    severidade: 'alta',
    explicacao: 'Uma biblioteca usada pelo sistema está numa versão com falha de segurança já catalogada (CVE/GHSA). Sistemas gerados por IA (Claude Code, Lovable, Bolt, Cursor) costumam fixar versões antigas e nunca atualizar.',
    risco: 'Falhas conhecidas têm exploração pública pronta: um atacante só procura quem ainda roda a versão vulnerável. Vai de XSS e poluição de protótipo a execução de código, dependendo da biblioteca.',
    correcao: 'Atualize a dependência para a versão corrigida (ou superior) e refaça o deploy. Rode uma verificação de dependências no projeto (npm audit / pip-audit / composer audit) e mantenha o lockfile atualizado.',
  },
  painel_admin_publico: {
    titulo: 'Painel administrativo aberto na internet',
    severidade: 'media',
    explicacao: 'A tela de login de administração (painel, phpMyAdmin, wp-admin) está acessível para qualquer pessoa.',
    risco: 'Alvo de tentativas de senha em massa; uma senha fraca vira invasão.',
    correcao: 'Restrinja o painel a IPs conhecidos ou VPN e ative 2FA.\n\n# Caddy\n@admin path /admin* /phpmyadmin*\n@fora not remote_ip 203.0.113.10/32\nrespond @admin @fora 403\n\n# Nginx\nlocation /admin { allow 203.0.113.10; deny all; }',
  },
  origem_exposta: {
    titulo: 'IP real do servidor exposto (fora do escudo)',
    severidade: 'alta',
    explicacao: 'O site usa um escudo (Cloudflare ou proxy), mas o servidor real responde direto pelo IP, que aparece em um subdomínio ou registro DNS.',
    risco: 'O atacante contorna o escudo: ataca o servidor direto, sem WAF e sem proteção contra DDoS.',
    correcao: 'Libere as portas 80/443 da origem só para os IPs do escudo e tire do DNS os registros que mostram o IP real.\n\n# ufw (exemplo com o proxy do Manager Security)\nsudo ufw default deny incoming\nsudo ufw allow from IP_DO_PROXY to any port 443 proto tcp\n\nO módulo Escudo gera a regra completa (ufw, iptables ou MikroTik) para cada site.',
  },
  sem_escudo: {
    titulo: 'Site sem escudo (proxy/WAF) na frente',
    severidade: 'info',
    explicacao: 'O servidor do site atende direto, sem um proxy com WAF e proteção contra DDoS na frente.',
    risco: 'Ataques chegam direto no servidor; não há filtro de SQL injection, XSS ou excesso de requisições.',
    correcao: 'Coloque o site atrás do Escudo do Manager Security (proxy próprio com WAF ou Cloudflare white-label) e feche a origem para os IPs do escudo.',
  },
  dos_sem_rate_limit: {
    titulo: 'Sem limite de requisições (exposto a sobrecarga)',
    severidade: 'media',
    explicacao: 'Não encontramos um limite de requisições (rate limit) nem um escudo (CDN/WAF) que segure um excesso de acessos. O servidor tende a atender tudo que chega — então, sob um pico, ele é quem cai.',
    risco: 'Um volume alto de acessos (um ataque de negação de serviço ou até um pico legítimo) pode deixar o sistema lento ou fora do ar. Sem limite, também fica fácil tentar senha atrás de senha nas telas de login.',
    correcao: 'Ligue um limite de requisições por IP — no Escudo do Manager Security já vem pronto: um limite geral e um mais apertado nas rotas de login. Em alternativa, ponha o site atrás de um CDN/WAF com proteção contra DDoS.',
  },
  dos_resposta_pesada: {
    titulo: 'Resposta pesada e sem cache (fácil de sobrecarregar)',
    severidade: 'media',
    explicacao: 'A página respondeu devagar e sem cache: a cada acesso o servidor faz todo o trabalho do zero, em vez de entregar algo já pronto.',
    risco: 'Com poucas requisições simultâneas o servidor já fica ocupado — um alvo fácil para negação de serviço, sem precisar de muito ataque.',
    correcao: 'Cacheie as páginas e respostas que não mudam a cada acesso (no CDN ou no próprio servidor) e jogue o trabalho pesado para segundo plano. No Escudo, o cache do CDN já absorve boa parte dos acessos.',
  },
  subdominio_exposto: {
    titulo: 'Subdomínio de teste ou esquecido publicado',
    severidade: 'media',
    explicacao: 'Um subdomínio de desenvolvimento, homologação ou acesso direto (dev, staging, origin, direct) está publicado.',
    risco: 'Ambientes de teste costumam ter senhas fracas, dados reais e nenhuma proteção.',
    correcao: 'Remova o registro DNS se não for mais usado; se for, proteja com login/VPN e coloque atrás do escudo.',
  },
  subdominio_takeover: {
    titulo: 'Tomada de subdomínio possível (CNAME órfão)',
    severidade: 'alta',
    explicacao: 'Um subdomínio do cliente aponta (CNAME) para um serviço externo (GitHub Pages, Heroku, S3, Netlify etc.) que não tem mais nada publicado — o recurso foi apagado, mas o apontamento ficou.',
    risco: 'Qualquer pessoa pode reivindicar aquele recurso no provedor e passar a servir o que quiser NO subdomínio do cliente: páginas falsas de login, golpes, roubo de cookies e de confiança da marca.',
    correcao: 'Remova o registro CNAME órfão do DNS, ou volte a publicar o recurso no provedor. Confira periodicamente os subdomínios que apontam para serviços de terceiros.',
  },
  porta_banco_exposta: {
    titulo: 'Porta de banco de dados aberta na internet',
    severidade: 'alta',
    explicacao: 'Um serviço de banco de dados (MySQL, PostgreSQL, Redis, MongoDB, Elasticsearch) aceita conexão de qualquer lugar.',
    risco: 'Bancos expostos são varridos o tempo todo; com senha fraca ou sem senha, os dados são roubados ou sequestrados.',
    correcao: 'O banco deve escutar só na rede interna (bind 127.0.0.1 ou IP privado) e o firewall deve bloquear a porta.\n\n',
  },
  porta_admin_exposta: {
    titulo: 'Porta de administração remota aberta',
    severidade: 'media',
    explicacao: 'Um acesso remoto de administração (SSH, Telnet, RDP, VNC, FTP, Docker) responde na internet.',
    risco: 'Alvo de força bruta; Telnet e FTP ainda enviam senha sem criptografia.',
    correcao: 'Feche a porta ou libere só para a VPN/IPs da equipe. Prefira SSH com chave (sem senha).\n\n',
  },
  isp_mikrotik_exposto: {
    titulo: 'Gerência do MikroTik exposta na internet',
    severidade: 'alta',
    explicacao: 'O Winbox ou a API do RouterOS responde para qualquer IP da internet.',
    risco: 'Roteadores MikroTik expostos são alvo de botnets e de falhas conhecidas; uma invasão derruba ou desvia a rede do provedor.',
    correcao: '/ip service set winbox address=10.0.0.0/8,192.168.0.0/16\n/ip service set api disabled=yes\n/ip service set api-ssl address=10.0.0.0/8\n/ip firewall filter add chain=input protocol=tcp dst-port=8291,8728,8729 src-address-list=!gerencia action=drop comment="Manager Security"\n\nMantenha o RouterOS atualizado (System → Packages → Check for updates).',
  },
  isp_painel_exposto: {
    titulo: 'Painel de gestão do provedor exposto',
    severidade: 'media',
    explicacao: 'O sistema de gestão (IXC, OLT, portal administrativo) está acessível na internet sem restrição de origem.',
    risco: 'Senhas vazadas de funcionários viram acesso total ao cadastro de assinantes, financeiro e rede.',
    correcao: 'Restrinja o acesso administrativo por IP/VPN, ative 2FA para todos os usuários e coloque o painel atrás do escudo com limite de tentativas de login.',
  },
  email_spf: {
    titulo: 'Domínio sem SPF',
    severidade: 'baixa',
    explicacao: 'O domínio não diz quais servidores podem enviar e-mail em nome dele.',
    risco: 'Golpistas enviam e-mails falsos usando o seu domínio (phishing para os seus clientes).',
    correcao: 'Crie um registro TXT no domínio, por exemplo:\nv=spf1 include:_spf.google.com ~all\n(troque pelo include do seu provedor de e-mail).',
  },
  email_dmarc: {
    titulo: 'Domínio sem DMARC',
    severidade: 'baixa',
    explicacao: 'Não há política dizendo o que fazer com e-mails falsos que usam o seu domínio.',
    risco: 'E-mails falsificados chegam na caixa de entrada dos seus clientes.',
    correcao: 'Crie o TXT _dmarc.seudominio.com.br com:\nv=DMARC1; p=quarantine; rua=mailto:dmarc@seudominio.com.br',
  },
};

/** Monta a correção das portas com a regra de firewall da porta específica. */
function correcaoPorta(chave, porta) {
  return `${CATALOGO[chave].correcao}${FIREWALL_PORTA(porta)}`;
}

const SEVERIDADES = ['critica', 'alta', 'media', 'baixa', 'info'];
const PESO = { critica: 0, alta: 1, media: 2, baixa: 3, info: 4 };

module.exports = { CATALOGO, SEVERIDADES, PESO, correcaoPorta };
