'use strict';

const dnsPromises = require('node:dns/promises');
const net = require('node:net');
const config = require('../config');
const { ErroNegocio } = require('./erros');

/** Resolvedor DNS padrão (os testes trocam por um falso). */
const dnsPadrao = {
  lookup: (host) => dnsPromises.lookup(host, { all: true, verbatim: true }),
  resolveTxt: (nome) => dnsPromises.resolveTxt(nome),
  resolve4: (nome) => dnsPromises.resolve4(nome),
  resolveMx: (nome) => dnsPromises.resolveMx(nome),
  resolveCname: (nome) => dnsPromises.resolveCname(nome),
};

/** Endereço privado, reservado ou local (não pode ser alvo de scan sem SECURITY_ALVO_REDE_INTERNA=1). */
function ipInterno(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = ip.toLowerCase();
  if (x.startsWith('::ffff:')) return ipInterno(x.slice(7));
  return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff');
}

/** Hostname DNS válido (sem porta, sem IP), em minúsculas e sem ponto final. */
function hostnameValido(h) {
  const t = String(h ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (t.length > 253 || !t.includes('.') && t !== 'localhost') return null;
  if (!t.split('.').every((p) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) return null;
  return t;
}

/** Normaliza a URL do alvo: http(s), sem credenciais, sem fragmento; devolve { url, hostname }. */
function normalizarUrl(entrada) {
  let t = String(entrada ?? '').trim();
  if (!t) throw new ErroNegocio('Informe a URL do alvo.', 422);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `https://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new ErroNegocio('URL inválida.', 422); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new ErroNegocio('Use um endereço http:// ou https://.', 422);
  if (u.username || u.password) throw new ErroNegocio('Não coloque usuário e senha na URL.', 422);
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) {
    if (!config.scan.redeInterna) throw new ErroNegocio('Cadastre o alvo pelo domínio, não pelo IP (a verificação de dono é feita no domínio).', 422);
  } else if (!hostnameValido(u.hostname)) throw new ErroNegocio('Domínio inválido.', 422);
  u.hash = '';
  const caminho = u.pathname.replace(/\/+$/, '');
  return { url: `${u.protocol}//${u.host}${caminho}`, hostname: u.hostname.toLowerCase(), origem: `${u.protocol}//${u.host}` };
}

/** Resolve e confere que o host aponta só para endereços públicos (proteção contra SSRF). */
async function resolverPublico(hostname, dns = dnsPadrao) {
  const h = hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(h) ? [{ address: h, family: net.isIP(h) }] : await dns.lookup(h);
  if (!ips.length) throw new ErroNegocio(`O domínio ${hostname} não resolve para nenhum endereço.`, 422);
  if (!config.scan.redeInterna && ips.some((i) => ipInterno(i.address))) {
    throw new ErroNegocio(`O domínio ${hostname} aponta para um endereço interno; o scan foi bloqueado.`, 422);
  }
  return ips.map((i) => i.address);
}

/**
 * Requisição HTTP do scanner: sem seguir redirecionamentos (o chamador decide), com tempo e tamanho máximos.
 * Devolve { status, headers, corpo (texto), cookies, url, redirecionamento } ou { erro }.
 */
async function requisitar(url, { metodo = 'GET', cabecalhos = {}, maxBytes = config.scan.maxBytes, timeoutMs = config.scan.timeoutMs, fetchImpl = fetch } = {}) {
  try {
    const resp = await fetchImpl(url, {
      method: metodo,
      redirect: 'manual',
      headers: { 'User-Agent': config.scan.agente, Accept: '*/*', ...cabecalhos },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let corpo = '';
    let truncado = false;
    if (resp.body && metodo !== 'HEAD') {
      const leitor = resp.body.getReader();
      const partes = [];
      let total = 0;
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { truncado = true; partes.push(value.subarray(0, value.length - (total - maxBytes))); await leitor.cancel().catch(() => {}); break; }
        partes.push(value);
      }
      corpo = Buffer.concat(partes).toString('utf8');
    }
    const cookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    return { status: resp.status, headers: resp.headers, corpo, truncado, cookies, url, redirecionamento: resp.headers.get('location') };
  } catch (err) {
    return { erro: err.name === 'TimeoutError' ? 'tempo esgotado' : err.cause?.code || err.message, url };
  }
}

/** Conecta numa porta TCP (sem enviar dados). true = aberta. */
function portaAberta(ip, porta, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port: porta });
    const fim = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => fim(false));
    s.once('connect', () => fim(true));
    s.once('error', () => fim(false));
  });
}

/**
 * Pede a página direto num IP mandando o Host do site (para provar que o IP é a origem real atrás do escudo).
 * Usa http/https do Node porque o fetch não permite trocar o cabeçalho Host.
 */
function requisitarIp(ip, hostname, { https = true, porta, caminho = '/', timeoutMs = config.scan.timeoutMs, maxBytes = 512 * 1024 } = {}) {
  const mod = require(https ? 'node:https' : 'node:http');
  return new Promise((resolve) => {
    const req = mod.request({ host: ip, port: porta ?? (https ? 443 : 80), path: caminho, method: 'GET', servername: https ? hostname : undefined,
      rejectUnauthorized: false, headers: { Host: hostname, 'User-Agent': config.scan.agente }, timeout: timeoutMs }, (res) => {
      const partes = [];
      let total = 0;
      res.on('data', (c) => { total += c.length; if (total <= maxBytes) partes.push(c); else res.destroy(); });
      res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, corpo: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
    req.on('error', (err) => resolve({ erro: err.code || err.message }));
    req.end();
  });
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { dnsPadrao, ipInterno, hostnameValido, normalizarUrl, resolverPublico, requisitar, requisitarIp, portaAberta, esperar };
