'use strict';

const net = require('node:net');
const config = require('../config');
const { CLOUDFLARE_V4, CLOUDFLARE_V6 } = require('../motor/verificacoes/infra');

/*
 * Nível 1 — proteção própria: proxy reverso Caddy com HTTPS automático, WAF OWASP CRS (Coraza), limite de requisições,
 * limite de tentativas de login e cabeçalhos de segurança. O Caddy precisa dos módulos coraza-caddy e caddy-ratelimit:
 *   xcaddy build --with github.com/corazawaf/coraza-caddy/v2 --with github.com/mholt/caddy-ratelimit
 * Nível 2 — Cloudflare for SaaS na frente: o Cloudflare entrega o tráfego ao mesmo Caddy (fallback origin), que pede o
 * certificado sob demanda só para hostnames ativos (consulta /api/escudo/permitido).
 */
const ROTAS_LOGIN = ['/login*', '/entrar*', '/wp-login.php', '/api/auth*', '/auth/*', '/admin/login*', '/user/login*'];

const id = (s) => `s${s.id}`;
const limpar = (t) => String(t).replace(/[\r\n`{}]/g, '');

function blocoSite(s) {
  const origem = new URL(s.origem);
  const https = origem.protocol === 'https:';
  const linhas = [
    `# ${limpar(s.cliente_nome ?? '')} · site #${s.id} · ${s.modo === 'cloudflare' ? 'Cloudflare → escudo → origem' : 'escudo → origem'}`,
    `${s.hostname} {`,
  ];
  if (s.modo === 'cloudflare') linhas.push('\ttls {', '\t\ton_demand', '\t}');
  linhas.push('\timport protecao_comum');
  if (s.waf) {
    linhas.push('\tcoraza_waf {', '\t\tload_owasp_crs', '\t\tdirectives `', '\t\t\tInclude @coraza.conf-recommended', '\t\t\tInclude @crs-setup.conf.example',
      '\t\t\tInclude @owasp_crs/*.conf', `\t\t\tSecRuleEngine ${s.waf_modo === 'detectar' ? 'DetectionOnly' : 'On'}`, '\t\t`', '\t}');
  }
  linhas.push('\trate_limit {',
    `\t\tzone geral_${id(s)} {`, '\t\t\tkey {client_ip}', `\t\t\tevents ${s.limite_rps}`, '\t\t\twindow 1s', '\t\t}',
    `\t\tzone login_${id(s)} {`, `\t\t\tmatch {`, `\t\t\t\tpath ${ROTAS_LOGIN.join(' ')}`, '\t\t\t\tmethod POST', '\t\t\t}', '\t\t\tkey {client_ip}', `\t\t\tevents ${s.limite_login_rpm}`, '\t\t\twindow 1m', '\t\t}',
    '\t}');
  linhas.push(`\treverse_proxy ${origem.protocol}//${origem.host} {`, '\t\theader_up Host {host}', '\t\theader_up X-Real-IP {client_ip}');
  if (https) linhas.push('\t\ttransport http {', `\t\t\ttls_server_name ${net.isIP(origem.hostname) ? s.hostname : origem.hostname}`, '\t\t}');
  linhas.push('\t}', '}');
  return linhas.join('\n');
}

/** Caddyfile completo da organização (todos os sites ativos ou pendentes). */
function caddyfile(cfg, sites, { geradoEm = new Date().toISOString() } = {}) {
  const ativos = sites.filter((s) => ['ativo', 'pendente'].includes(s.status));
  const temCf = ativos.some((s) => s.modo === 'cloudflare');
  const global = ['{'];
  if (cfg?.caddy_email_acme) global.push(`\temail ${limpar(cfg.caddy_email_acme)}`);
  global.push('\torder coraza_waf first', '\torder rate_limit before basic_auth');
  if (temCf) global.push('\ton_demand_tls {', `\t\task ${config.urlInterna}/api/escudo/permitido`, '\t}');
  global.push('\tservers {', `\t\ttrusted_proxies static ${[...CLOUDFLARE_V4, ...CLOUDFLARE_V6].join(' ')}`, '\t\tclient_ip_headers CF-Connecting-IP X-Forwarded-For', '\t}', '}');
  return [
    `# Gerado pelo Manager Security em ${geradoEm}. Não edite à mão: a próxima geração sobrescreve.`,
    '# Requer Caddy com coraza-caddy e caddy-ratelimit:',
    '#   xcaddy build --with github.com/corazawaf/coraza-caddy/v2 --with github.com/mholt/caddy-ratelimit',
    global.join('\n'),
    '',
    '(protecao_comum) {',
    '\tencode zstd gzip',
    '\theader {',
    '\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"',
    '\t\tX-Content-Type-Options "nosniff"',
    '\t\tReferrer-Policy "strict-origin-when-cross-origin"',
    '\t\t-Server',
    '\t\t-X-Powered-By',
    '\t}',
    '\t@proibidos path /.env* /.git/* /*.sql /*.bak /backup* /.DS_Store /docker-compose.yml /.npmrc /.htpasswd',
    '\trespond @proibidos 404',
    '}',
    '',
    ...ativos.map(blocoSite).flatMap((b) => [b, '']),
  ].join('\n');
}

/** IPs que podem falar com a origem: os do proxy próprio; sem eles, no modo Cloudflare, as faixas do Cloudflare. */
function ipsPermitidos(cfg, site) {
  const proprios = String(cfg?.proxy_ips ?? '').split(/[\s,;]+/).filter((ip) => net.isIP(ip.split('/')[0]));
  if (proprios.length) return { ips: proprios, origem: 'IPs do proxy do Manager Security' };
  if (site.modo === 'cloudflare') return { ips: [...CLOUDFLARE_V4, ...CLOUDFLARE_V6], origem: 'faixas do Cloudflare (configure os IPs do proxy para restringir mais)' };
  return { ips: [], origem: null };
}

/** Regras para a origem só aceitar 80/443 vindo do escudo (esconde o IP real). */
function firewall(tipo, { ips, origemIp, hostname }) {
  const v4 = ips.filter((i) => net.isIPv4(i.split('/')[0]));
  const v6 = ips.filter((i) => net.isIPv6(i.split('/')[0]));
  const cab = `# Manager Security — origem de ${hostname}: portas 80/443 só para o escudo.\n# Antes de aplicar, garanta outro acesso de administração (SSH/VPN) para não se trancar fora.`;
  if (tipo === 'ufw') {
    return [cab, ...ips.map((ip) => `sudo ufw allow from ${ip} to any port 80,443 proto tcp comment 'Manager Security escudo'`),
      'sudo ufw deny 80/tcp', 'sudo ufw deny 443/tcp', 'sudo ufw reload'].join('\n');
  }
  if (tipo === 'iptables') {
    const regras = (bin, lista) => [`${bin} -N MS_ESCUDO 2>/dev/null || ${bin} -F MS_ESCUDO`, ...lista.map((ip) => `${bin} -A MS_ESCUDO -s ${ip} -j ACCEPT`),
      `${bin} -A MS_ESCUDO -j DROP`, `${bin} -C INPUT -p tcp -m multiport --dports 80,443 -j MS_ESCUDO 2>/dev/null || ${bin} -I INPUT -p tcp -m multiport --dports 80,443 -j MS_ESCUDO`];
    return [cab, ...regras('iptables', v4), ...(v6.length ? regras('ip6tables', v6) : []), '# Salve: netfilter-persistent save (Debian/Ubuntu)'].join('\n');
  }
  if (tipo === 'mikrotik') {
    const destino = origemIp ? ` dst-address=${origemIp}` : ' dst-address=IP_DA_ORIGEM';
    return [cab, '/ip firewall address-list remove [find list=ms-escudo]',
      ...v4.map((ip) => `/ip firewall address-list add list=ms-escudo address=${ip} comment="Manager Security escudo"`),
      `/ip firewall filter add chain=forward protocol=tcp dst-port=80,443${destino} src-address-list=!ms-escudo action=drop comment="Manager Security: ${hostname} só pelo escudo"`,
      ...(v6.length ? ['/ipv6 firewall address-list remove [find list=ms-escudo]', ...v6.map((ip) => `/ipv6 firewall address-list add list=ms-escudo address=${ip}`),
        `/ipv6 firewall filter add chain=forward protocol=tcp dst-port=80,443 src-address-list=!ms-escudo action=drop comment="Manager Security: ${hostname} só pelo escudo"`] : []),
    ].join('\n');
  }
  return null;
}

/** Custo estimado do Cloudflare for SaaS: 100 hostnames grátis, depois US$ 0,10 por hostname/mês (mais o plano da zona). */
function custos(total) {
  const excedente = Math.max(0, total - config.cloudflare.hostnamesGratis);
  return { hostnames: total, gratis: config.cloudflare.hostnamesGratis, excedentes: excedente, usd_mes: Math.round(excedente * config.cloudflare.precoHostnameUsd * 100) / 100 };
}

module.exports = { caddyfile, firewall, ipsPermitidos, custos, ROTAS_LOGIN };
