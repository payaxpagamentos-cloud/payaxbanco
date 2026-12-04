'use strict';

const net = require('node:net');
const { titulo } = require('./web');
const { correcaoPorta } = require('../catalogo');
const { ipInterno } = require('../../lib/rede');

// Faixas IPv4 do Cloudflare (https://www.cloudflare.com/ips-v4). Mudam raramente; revise periodicamente.
const CLOUDFLARE_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const CLOUDFLARE_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

const listaBloqueio = (() => {
  const b = new net.BlockList();
  for (const f of CLOUDFLARE_V4) { const [ip, p] = f.split('/'); b.addSubnet(ip, Number(p), 'ipv4'); }
  for (const f of CLOUDFLARE_V6) { const [ip, p] = f.split('/'); b.addSubnet(ip, Number(p), 'ipv6'); }
  return b;
})();
const ehCloudflare = (ip) => { try { return listaBloqueio.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; } };

/** Escudo na frente do site: cloudflare, o proxy próprio (IPs configurados no Escudo) ou nenhum. */
async function escudo(ctx) {
  const ips = ctx.ips;
  const h = ctx.home.headers;
  let tipo = 'nenhum';
  if (ips.some(ehCloudflare) || h.get('cf-ray') || /cloudflare/i.test(h.get('server') ?? '')) tipo = 'cloudflare';
  else if (ctx.proxyIps.length && ips.every((ip) => ctx.proxyIps.includes(ip))) tipo = 'manager';
  else if (h.get('x-sucuri-id') || h.get('x-akamai-transformed') || /akamai|sucuri|incapsula/i.test(`${h.get('server')} ${h.get('x-cdn')}`)) tipo = 'outro';
  ctx.escudo = tipo;
  ctx.ipsEscudo = (ip) => ehCloudflare(ip) || ctx.proxyIps.includes(ip);
  ctx.registrar(`Escudo detectado: ${tipo} (IPs ${ips.join(', ')})`);
  if (tipo === 'nenhum') ctx.achar({ verificacao: 'sem_escudo', local: ctx.hostname, comprovado: true, evidencia: { resumo: `O domínio aponta direto para ${ips.join(', ')}, sem proxy/WAF na frente`, ips } });
}

const SUBDOMINIOS = ['dev', 'staging', 'homolog', 'hml', 'teste', 'test', 'beta', 'old', 'antigo', 'origin', 'direct', 'direto', 'admin', 'painel', 'api', 'app',
  'mail', 'webmail', 'cpanel', 'ftp', 'vpn', 'ixc', 'sistema', 'central', 'radius'];
const TESTE = new Set(['dev', 'staging', 'homolog', 'hml', 'teste', 'test', 'beta', 'old', 'antigo']);

/** Domínio base para subdomínios: o host sem "www.". */
const dominioBase = (h) => h.replace(/^www\./, '');

async function subdominios(ctx) {
  const base = dominioBase(ctx.hostname);
  const encontrados = [];
  for (const s of SUBDOMINIOS) {
    const nome = `${s}.${base}`;
    if (nome === ctx.hostname) continue;
    let ips = [];
    try { ips = await ctx.dns.resolve4(nome); } catch { continue; }
    ips = ips.filter((ip) => !ipInterno(ip));
    if (ips.length) encontrados.push({ nome, prefixo: s, ips });
  }
  ctx.subdominios = encontrados;
  ctx.registrar(`${encontrados.length} subdomínio(s) conhecido(s) respondendo no DNS`);
  for (const e of encontrados.filter((x) => TESTE.has(x.prefixo))) {
    ctx.achar({ verificacao: 'subdominio_exposto', chave: e.nome, local: e.nome, comprovado: false, evidencia: { resumo: `${e.nome} publicado no DNS (${e.ips.join(', ')})`, ips: e.ips } });
  }
}

/*
 * Tomada de subdomínio (subdomain takeover): um subdomínio aponta (CNAME) para um serviço externo que não
 * tem mais nada publicado. A detecção é passiva e COMPROVÁVEL: o provedor responde com uma marca de "recurso
 * não reivindicado". Não reivindicamos nada — só lemos a página pública e confirmamos o CNAME órfão.
 */
const TAKEOVER = [
  { nome: 'GitHub Pages', cname: /\.github\.io$/i, marca: /there isn't a github pages site here|404.{0,6}not found/i },
  { nome: 'Heroku', cname: /\.herok(?:uapp|udns)\.com$/i, marca: /no such app/i },
  { nome: 'Amazon S3', cname: /s3[.-][\w-]*\.?amazonaws\.com$/i, marca: /nosuchbucket|the specified bucket does not exist/i },
  { nome: 'Netlify', cname: /\.netlify\.(?:app|com)$/i, marca: /not found[\s\S]{0,40}request id/i },
  { nome: 'Fastly', cname: /\.fastly\.net$/i, marca: /fastly error: unknown domain/i },
  { nome: 'Shopify', cname: /\.myshopify\.com$/i, marca: /sorry, this shop is currently unavailable/i },
  { nome: 'Surge.sh', cname: /\.surge\.sh$/i, marca: /project not found/i },
  { nome: 'Pantheon', cname: /\.pantheonsite\.io$/i, marca: /404 unknown site|the gods are wise/i },
  { nome: 'Cargo', cname: /\.cargocollective\.com$/i, marca: /404 not found/i },
];

async function takeover(ctx) {
  for (const s of ctx.subdominios ?? []) {
    let cname = '';
    try { cname = (await ctx.dns.resolveCname(s.nome))[0] ?? ''; } catch { continue; }
    const prov = TAKEOVER.find((p) => p.cname.test(cname));
    if (!prov) continue;
    const r = await ctx.get(`https://${s.nome}`);
    if (r.erro) {
      ctx.achar({ verificacao: 'subdominio_takeover', chave: s.nome, local: s.nome, comprovado: false, severidade: 'media',
        titulo: `${s.nome} aponta para ${prov.nome} sem resposta (possível tomada)`,
        evidencia: { resumo: `${s.nome} tem CNAME para ${cname} (${prov.nome}), que não respondeu — o recurso pode estar livre para ser reivindicado`, subdominio: s.nome, cname, provedor: prov.nome, erro: r.erro } });
      continue;
    }
    if (prov.marca.test(r.corpo ?? '')) {
      ctx.achar({ verificacao: 'subdominio_takeover', chave: s.nome, local: s.nome, comprovado: true, severidade: 'alta',
        titulo: `Tomada de subdomínio possível: ${s.nome} (${prov.nome})`,
        evidencia: { resumo: `${s.nome} aponta (CNAME) para ${cname} em ${prov.nome}, que respondeu "recurso não reivindicado" — um atacante pode criar o recurso e servir conteúdo no subdomínio do cliente`, subdominio: s.nome, cname, provedor: prov.nome, status: r.status } });
    }
  }
}

/** Atrás de um escudo, procura o IP real: subdomínios fora do escudo que respondem o MESMO site quando chamados pelo IP. */
async function origem(ctx) {
  if (ctx.escudo === 'nenhum' || ctx.escudo === 'outro') return;
  const tituloSite = titulo(ctx.home.corpo);
  const candidatos = new Map();
  for (const s of ctx.subdominios ?? []) for (const ip of s.ips) if (!ctx.ipsEscudo(ip)) candidatos.set(ip, s.nome);
  for (const [ip, via] of candidatos) {
    let r = await ctx.getIp(ip, ctx.hostname, { https: true });
    if (r.erro) r = await ctx.getIp(ip, ctx.hostname, { https: false });
    const mesmo = !r.erro && r.status >= 200 && r.status < 400 && tituloSite && titulo(r.corpo) === tituloSite;
    if (mesmo) ctx.origensComprovadas.push(ip);
    ctx.achar({ verificacao: 'origem_exposta', chave: ip, local: ip, comprovado: Boolean(mesmo), severidade: mesmo ? 'alta' : 'media',
      evidencia: { resumo: mesmo
        ? `O IP ${ip} (de ${via}) respondeu o mesmo site ("${tituloSite}") direto, sem passar pelo escudo`
        : `${via} aponta para ${ip}, fora do escudo; pode ser o servidor real`, ip, via } });
  }
}

/* Portas TCP verificadas (só conexão, sem enviar dados). */
const PORTAS = [
  [21, 'FTP', 'porta_admin_exposta', 'media'], [22, 'SSH', 'porta_admin_exposta', 'baixa'], [23, 'Telnet', 'porta_admin_exposta', 'alta'],
  [2375, 'Docker API sem TLS', 'porta_admin_exposta', 'critica'], [3306, 'MySQL', 'porta_banco_exposta', 'alta'], [3389, 'RDP (área de trabalho remota)', 'porta_admin_exposta', 'alta'],
  [5432, 'PostgreSQL', 'porta_banco_exposta', 'alta'], [5900, 'VNC', 'porta_admin_exposta', 'alta'], [6379, 'Redis', 'porta_banco_exposta', 'alta'],
  [8291, 'MikroTik Winbox', 'isp_mikrotik_exposto', 'alta'], [8728, 'MikroTik API', 'isp_mikrotik_exposto', 'alta'], [8729, 'MikroTik API-SSL', 'isp_mikrotik_exposto', 'media'],
  [9200, 'Elasticsearch', 'porta_banco_exposta', 'alta'], [11211, 'Memcached', 'porta_banco_exposta', 'alta'], [27017, 'MongoDB', 'porta_banco_exposta', 'alta'],
];

async function portas(ctx) {
  // Os IPs do Cloudflare só repassam web: as portas são testadas nos IPs que respondem pelo domínio fora do escudo e nas origens comprovadas.
  const ips = [...new Set([...ctx.ips.filter((ip) => !ehCloudflare(ip)), ...ctx.origensComprovadas])].slice(0, 4);
  for (const ip of ips) {
    const abertas = [];
    for (let i = 0; i < PORTAS.length; i += 5) {
      const lote = PORTAS.slice(i, i + 5);
      const r = await Promise.all(lote.map(([p]) => ctx.conectar(ip, p)));
      lote.forEach((x, j) => { if (r[j]) abertas.push(x); });
    }
    for (const [porta, nome, verificacao, severidade] of abertas) {
      ctx.achar({ verificacao, chave: `${ip}:${porta}`, local: `${ip}:${porta}`, comprovado: true, severidade, titulo: `${nome} aberto na internet (porta ${porta})`,
        correcao: correcaoPorta(verificacao, porta), evidencia: { resumo: `A porta ${porta} (${nome}) aceitou conexão em ${ip}`, ip, porta, servico: nome } });
    }
  }
}

async function email(ctx) {
  const base = dominioBase(ctx.hostname);
  let mx = [];
  try { mx = await ctx.dns.resolveMx(base); } catch { /* sem MX */ }
  if (!mx.length) return;
  const txt = async (nome) => { try { return (await ctx.dns.resolveTxt(nome)).map((r) => r.join('')); } catch { return []; } };
  if (!(await txt(base)).some((t) => /^v=spf1\b/i.test(t))) ctx.achar({ verificacao: 'email_spf', local: base, comprovado: true, evidencia: { resumo: `${base} recebe e-mail (MX) mas não tem registro SPF` } });
  if (!(await txt(`_dmarc.${base}`)).some((t) => /^v=DMARC1\b/i.test(t))) ctx.achar({ verificacao: 'email_dmarc', local: `_dmarc.${base}`, comprovado: true, evidencia: { resumo: `${base} não tem registro DMARC` } });
}

module.exports = { escudo, subdominios, takeover, origem, portas, email, ehCloudflare, CLOUDFLARE_V4, CLOUDFLARE_V6 };
