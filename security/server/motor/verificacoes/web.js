'use strict';

const tls = require('node:tls');
const crypto = require('node:crypto');
const { CATALOGO } = require('../catalogo');

/*
 * Verificações web (passivas: só leitura com GET, sem enviar ataques).
 * Cada função recebe o contexto do scan (ctx) e registra achados com ctx.achar().
 */

const hash = (t) => crypto.createHash('sha256').update(t ?? '').digest('hex').slice(0, 16);
const titulo = (html) => (/<title[^>]*>([^<]{0,200})<\/title>/i.exec(html ?? '')?.[1] ?? '').trim();
const ehHtml = (r) => /text\/html/i.test(r.headers?.get?.('content-type') ?? '') || /^\s*<(!doctype|html)/i.test(r.corpo ?? '');

/** Página inicial (seguindo até 5 redirecionamentos dentro do mesmo host) e a "página de não encontrado" de referência. */
async function preparar(ctx) {
  let url = ctx.url.endsWith('/') ? ctx.url : `${ctx.url}/`;
  let r;
  for (let i = 0; i < 5; i++) {
    r = await ctx.get(url);
    if (r.erro || r.status < 300 || r.status >= 400 || !r.redirecionamento) break;
    const prox = new URL(r.redirecionamento, url);
    if (prox.hostname !== ctx.hostname) break;
    url = prox.href;
  }
  if (r.erro) throw new Error(`Não foi possível abrir ${url}: ${r.erro}`);
  ctx.home = { ...r, urlFinal: url };
  ctx.baseUrl = new URL(url).origin;
  // Sites que respondem 200 para qualquer caminho (SPA): a comparação com esta página evita falso positivo.
  const b = await ctx.get(`${ctx.baseUrl}/manager-security-${crypto.randomBytes(6).toString('hex')}-nao-existe`);
  ctx.naoEncontrado = { status: b.status, hash: hash(b.corpo), titulo: titulo(b.corpo) };
}

/** Resposta "de verdade" (não é a página genérica que o site devolve para tudo). */
function respostaReal(ctx, r) {
  if (r.erro || r.status !== 200) return false;
  if (ctx.naoEncontrado.status === 200 && (hash(r.corpo) === ctx.naoEncontrado.hash || (ehHtml(r) && titulo(r.corpo) === ctx.naoEncontrado.titulo && titulo(r.corpo)))) return false;
  return true;
}

async function https(ctx) {
  const u = new URL(ctx.baseUrl);
  if (u.protocol === 'https:') {
    const http = await ctx.get(`http://${u.host}/`);
    if (!http.erro && http.status === 200) {
      ctx.achar({ verificacao: 'https_ausente', local: `http://${u.host}/`, comprovado: true,
        evidencia: { resumo: 'http:// respondeu 200 com o conteúdo, sem redirecionar para https://', status: http.status } });
    }
  } else {
    const s = await ctx.get(`https://${u.host}/`);
    ctx.achar({ verificacao: 'https_ausente', local: ctx.baseUrl, comprovado: true, severidade: s.erro ? 'alta' : 'media',
      evidencia: { resumo: s.erro ? `O site só funciona em http:// (https:// falhou: ${s.erro})` : 'O alvo foi cadastrado e responde em http://; existe https://, mas não é obrigatório.' } });
  }
}

/** Certificado e versões de TLS (só para https). */
async function certificado(ctx) {
  const u = new URL(ctx.baseUrl);
  if (u.protocol !== 'https:' || ctx.semTls) return;
  const porta = Number(u.port) || 443;
  const info = await new Promise((resolve) => {
    const s = tls.connect({ host: u.hostname, port: porta, servername: u.hostname, rejectUnauthorized: false, timeout: 8000 }, () => {
      const c = s.getPeerCertificate();
      resolve({ autorizado: s.authorized, erro: s.authorizationError, vence: c?.valid_to, emissor: c?.issuer?.O, protocolo: s.getProtocol() });
      s.end();
    });
    s.on('error', (err) => resolve({ falha: err.code || err.message }));
    s.on('timeout', () => { s.destroy(); resolve({ falha: 'tempo esgotado' }); });
  });
  if (info.falha) return;
  const dias = info.vence ? Math.floor((Date.parse(info.vence) - Date.now()) / 86_400_000) : null;
  if (!info.autorizado || (dias !== null && dias < 15)) {
    ctx.achar({ verificacao: 'tls_certificado', local: `${u.hostname}:${porta}`, comprovado: true, severidade: !info.autorizado || dias < 0 ? 'alta' : 'media',
      evidencia: { resumo: !info.autorizado ? `Certificado rejeitado: ${info.erro}` : `Certificado vence em ${dias} dia(s)`, vence: info.vence, emissor: info.emissor } });
  }
  const antigo = await new Promise((resolve) => {
    const s = tls.connect({ host: u.hostname, port: porta, servername: u.hostname, rejectUnauthorized: false, minVersion: 'TLSv1', maxVersion: 'TLSv1.1',
      ciphers: 'DEFAULT:@SECLEVEL=0', timeout: 8000 }, () => { const p = s.getProtocol(); s.end(); resolve(p); });
    s.on('error', () => resolve(null));
    s.on('timeout', () => { s.destroy(); resolve(null); });
  });
  if (antigo) ctx.achar({ verificacao: 'tls_versao_antiga', local: `${u.hostname}:${porta}`, comprovado: true, evidencia: { resumo: `Handshake aceito com ${antigo}` } });
}

function cabecalhos(ctx) {
  const h = ctx.home.headers;
  const https = ctx.baseUrl.startsWith('https:');
  if (https && !h.get('strict-transport-security')) ctx.achar({ verificacao: 'hsts_ausente', local: ctx.home.urlFinal, comprovado: true, evidencia: { resumo: 'Resposta sem Strict-Transport-Security' } });
  const csp = h.get('content-security-policy') ?? '';
  const faltando = [];
  if (!h.get('x-content-type-options')) faltando.push('X-Content-Type-Options');
  if (!h.get('x-frame-options') && !/frame-ancestors/i.test(csp)) faltando.push('X-Frame-Options (ou CSP frame-ancestors)');
  if (!csp) faltando.push('Content-Security-Policy');
  if (!h.get('referrer-policy')) faltando.push('Referrer-Policy');
  if (faltando.length >= 2) ctx.achar({ verificacao: 'cabecalhos_ausentes', local: ctx.home.urlFinal, comprovado: true, evidencia: { resumo: `Ausentes: ${faltando.join(', ')}`, ausentes: faltando } });
  const exposto = [['server', h.get('server')], ['x-powered-by', h.get('x-powered-by')], ['x-aspnet-version', h.get('x-aspnet-version')]]
    .filter(([k, v]) => v && (k !== 'server' || /\d/.test(v)));
  if (exposto.length) ctx.achar({ verificacao: 'versao_exposta', local: ctx.home.urlFinal, comprovado: true, evidencia: { resumo: exposto.map(([k, v]) => `${k}: ${v}`).join('; ') } });
}

function cookies(ctx) {
  const https = ctx.baseUrl.startsWith('https:');
  for (const c of ctx.home.cookies ?? []) {
    const [par, ...flags] = c.split(';').map((x) => x.trim());
    const nome = par.split('=')[0];
    if (!/sess|sid|token|auth|jwt|login|laravel_session|phpsessid|connect\.sid/i.test(nome)) continue;
    const f = flags.map((x) => x.toLowerCase());
    const falta = [];
    if (https && !f.includes('secure')) falta.push('Secure');
    if (!f.includes('httponly')) falta.push('HttpOnly');
    if (!f.some((x) => x.startsWith('samesite'))) falta.push('SameSite');
    if (falta.length) ctx.achar({ verificacao: 'cookie_inseguro', chave: nome, local: ctx.home.urlFinal, comprovado: true, evidencia: { resumo: `Cookie "${nome}" sem ${falta.join(', ')}`, cookie: nome, ausentes: falta } });
  }
}

async function cors(ctx) {
  const origem = 'https://teste-cors.managersecurity.invalid';
  const alvos = [ctx.home.urlFinal, ...(ctx.rotasApi ?? []).slice(0, 2).map((p) => `${ctx.baseUrl}${p}`)];
  for (const url of alvos) {
    const r = await ctx.get(url, { cabecalhos: { Origin: origem } });
    if (r.erro) continue;
    const acao = r.headers.get('access-control-allow-origin');
    const cred = r.headers.get('access-control-allow-credentials');
    if (acao === origem && cred === 'true') {
      ctx.achar({ verificacao: 'cors_aberto', local: url, comprovado: true,
        evidencia: { resumo: 'O servidor devolveu Access-Control-Allow-Origin com a origem de teste e Allow-Credentials: true', origem_teste: origem } });
      return;
    }
  }
}

/* Arquivos que não deveriam estar públicos. confirma(): assinatura do conteúdo, para não acusar uma página genérica. */
const ARQUIVOS = [
  { caminho: '/.env', verificacao: 'arquivo_exposto', confirma: (t) => /^[A-Z][A-Z0-9_]{1,60}\s*=/m.test(t) && !/<html/i.test(t), tipo: 'env' },
  { caminho: '/.env.local', verificacao: 'arquivo_exposto', confirma: (t) => /^[A-Z][A-Z0-9_]{1,60}\s*=/m.test(t) && !/<html/i.test(t), tipo: 'env' },
  { caminho: '/.env.production', verificacao: 'arquivo_exposto', confirma: (t) => /^[A-Z][A-Z0-9_]{1,60}\s*=/m.test(t) && !/<html/i.test(t), tipo: 'env' },
  { caminho: '/.git/HEAD', verificacao: 'git_exposto', confirma: (t) => /^ref: refs\/heads\//.test(t.trim()) },
  { caminho: '/.git/config', verificacao: 'git_exposto', confirma: (t) => /\[core\]/.test(t) },
  { caminho: '/backup.sql', verificacao: 'arquivo_exposto', confirma: (t) => /(CREATE TABLE|INSERT INTO)/i.test(t) },
  { caminho: '/dump.sql', verificacao: 'arquivo_exposto', confirma: (t) => /(CREATE TABLE|INSERT INTO)/i.test(t) },
  { caminho: '/database.sql', verificacao: 'arquivo_exposto', confirma: (t) => /(CREATE TABLE|INSERT INTO)/i.test(t) },
  { caminho: '/backup.zip', verificacao: 'arquivo_exposto', confirma: (t, r) => t.startsWith('PK\u0003\u0004') || /zip|octet-stream/.test(r.headers.get('content-type') ?? '') },
  { caminho: '/backup.tar.gz', verificacao: 'arquivo_exposto', confirma: (_t, r) => /gzip|x-tar|octet-stream/.test(r.headers.get('content-type') ?? '') },
  { caminho: '/wp-config.php.bak', verificacao: 'arquivo_exposto', confirma: (t) => /DB_PASSWORD/.test(t) },
  { caminho: '/config.php.bak', verificacao: 'arquivo_exposto', confirma: (t) => /(password|senha)\s*['"]?\s*[=:]/i.test(t) && /<\?php/.test(t) },
  { caminho: '/.htpasswd', verificacao: 'arquivo_exposto', confirma: (t) => /^[^:\s]+:(\$apr1\$|\$2[aby]\$|\{SHA\})/m.test(t) },
  { caminho: '/.npmrc', verificacao: 'arquivo_exposto', confirma: (t) => /_authToken/.test(t) },
  { caminho: '/.aws/credentials', verificacao: 'arquivo_exposto', confirma: (t) => /aws_secret_access_key/i.test(t) },
  { caminho: '/docker-compose.yml', verificacao: 'arquivo_exposto', confirma: (t) => /^services:/m.test(t), severidade: 'alta' },
  { caminho: '/.DS_Store', verificacao: 'arquivo_exposto', confirma: (t) => t.includes('Bud1'), severidade: 'baixa' },
  { caminho: '/phpinfo.php', verificacao: 'arquivo_exposto', confirma: (t) => /phpinfo\(\)|<title>PHP \d/i.test(t), severidade: 'media' },
  { caminho: '/info.php', verificacao: 'arquivo_exposto', confirma: (t) => /phpinfo\(\)|<title>PHP \d/i.test(t), severidade: 'media' },
  { caminho: '/server-status', verificacao: 'arquivo_exposto', confirma: (t) => /Apache Server Status/i.test(t), severidade: 'media' },
  { caminho: '/actuator/env', verificacao: 'arquivo_exposto', confirma: (t) => /"propertySources"/.test(t), severidade: 'alta' },
];

async function arquivos(ctx) {
  for (const a of ARQUIVOS) {
    const r = await ctx.get(`${ctx.baseUrl}${a.caminho}`, { maxBytes: 64 * 1024 });
    if (!respostaReal(ctx, r) || !a.confirma(r.corpo, r)) continue;
    const evidencia = { resumo: `${a.caminho} respondeu 200 com conteúdo característico`, status: r.status, tamanho_lido: r.corpo.length };
    if (a.tipo === 'env') {
      // Só os NOMES das variáveis vão para a evidência, nunca os valores.
      const nomes = [...r.corpo.matchAll(/^([A-Z][A-Z0-9_]{1,60})\s*=/gm)].map((m) => m[1]);
      evidencia.variaveis = nomes.slice(0, 40);
      evidencia.resumo = `${a.caminho} publicado com ${nomes.length} variável(is): ${nomes.slice(0, 8).join(', ')}${nomes.length > 8 ? '…' : ''}`;
    }
    ctx.achar({ verificacao: a.verificacao, chave: a.caminho, local: `${ctx.baseUrl}${a.caminho}`, comprovado: true, severidade: a.severidade, evidencia });
  }
}

async function listagem(ctx) {
  for (const caminho of ['/', '/uploads/', '/files/', '/backup/', '/backups/', '/storage/']) {
    const r = caminho === '/' ? ctx.home : await ctx.get(`${ctx.baseUrl}${caminho}`, { maxBytes: 64 * 1024 });
    if (!r.erro && r.status === 200 && /<title>\s*Index of \//i.test(r.corpo)) {
      ctx.achar({ verificacao: 'listagem_diretorio', chave: caminho, local: `${ctx.baseUrl}${caminho}`, comprovado: true, evidencia: { resumo: `Listagem de arquivos em ${caminho}` } });
    }
  }
}

const PAINEIS = ['/admin', '/admin/', '/administrator/', '/wp-admin/', '/wp-login.php', '/phpmyadmin/', '/adminer.php', '/painel'];
const temSenha = (t) => /<input[^>]+type\s*=\s*["']?password/i.test(t);
const ISP = [[/ixc\s*soft|ixcsoft|ixcprovedor/i, 'IXC Soft'], [/smartolt|fiberhome|huawei.*(olt|ma5600|ma5800)|zte.*(olt|c300|c600)/i, 'OLT'],
  [/mikrotik|routeros|webfig/i, 'MikroTik WebFig'], [/mk-?auth/i, 'MK-Auth'], [/sgp\b.*provedor|hubsoft|voalle|radius manager|daloradius/i, 'sistema de provedor']];

async function paineis(ctx) {
  const vistos = new Set();
  const conferir = (r, url) => {
    if (!respostaReal(ctx, r) && r !== ctx.home) return;
    if (r.status !== 200 || !temSenha(r.corpo)) return;
    const isp = ISP.find(([re]) => re.test(r.corpo) || re.test(titulo(r.corpo)));
    const chave = isp ? `isp:${isp[1]}` : new URL(url).pathname;
    if (vistos.has(chave)) return;
    vistos.add(chave);
    if (isp) {
      ctx.achar({ verificacao: 'isp_painel_exposto', chave, local: url, comprovado: true, evidencia: { resumo: `Tela de login do ${isp[1]} acessível na internet`, titulo: titulo(r.corpo) } });
    } else if (url !== ctx.home.urlFinal || ctx.alvo.tipo === 'painel_isp') {
      ctx.achar({ verificacao: 'painel_admin_publico', chave, local: url, comprovado: true, evidencia: { resumo: `Tela de login administrativo em ${new URL(url).pathname}`, titulo: titulo(r.corpo) } });
    }
  };
  conferir(ctx.home, ctx.home.urlFinal);
  for (const p of PAINEIS) {
    const url = `${ctx.baseUrl}${p}`;
    const r = await ctx.get(url, { maxBytes: 256 * 1024 });
    conferir(r, url);
  }
}

module.exports = { preparar, respostaReal, https, certificado, cabecalhos, cookies, cors, arquivos, listagem, paineis, titulo, CATALOGO };
