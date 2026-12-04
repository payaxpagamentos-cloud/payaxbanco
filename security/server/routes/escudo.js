'use strict';

const { Router } = require('express');
const net = require('node:net');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { conferirVersao } = require('../lib/http');
const { cifrar, decifrar } = require('../lib/cripto');
const { Cloudflare, registrosDoHostname } = require('../lib/cloudflare');
const escudo = require('../lib/escudo');
const { hostnameValido, normalizarUrl } = require('../lib/rede');

// Origem do escudo pode ser um IP (servidor real). Aceita http(s)://host[:porta], com IP ou domínio.
function origemEscudo(entrada) {
  let t = String(entrada ?? '').trim();
  if (!t) throw new ErroNegocio('Informe a origem (para onde o escudo encaminha).', 422);
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  let u; try { u = new URL(t); } catch { throw new ErroNegocio('Origem inválida.', 422); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new ErroNegocio('A origem deve ser http:// ou https://.', 422);
  return `${u.protocol}//${u.host}`;
}
const v = require('../lib/validacao');

/** Rota pública usada pelo Caddy (on_demand_tls "ask"): só emite certificado para hostname com escudo ativo. */
function permitido(db) {
  return (req, res) => {
    const h = String(req.query.domain ?? '').toLowerCase().replace(/\.$/, '');
    if (!hostnameValido(h)) return res.status(400).send('dominio invalido');
    const ok = db.prepare("SELECT 1 FROM escudo_sites WHERE hostname = ? AND status = 'ativo'").get(h);
    return ok ? res.status(200).send('ok') : res.status(404).send('nao autorizado');
  };
}

module.exports = (db, extras = {}) => {
  const r = Router();
  const cliente = (cfg) => new Cloudflare({ zoneId: cfg.cf_zone_id, token: decifrar(cfg.cf_token_cifrado), fetchImpl: extras.cloudflareFetch });
  const pegarCfg = (org) => db.prepare('SELECT * FROM escudo_config WHERE organizacao_id = ?').get(org);
  const cfgPublica = (c) => (c ? { cf_zone_id: c.cf_zone_id, cf_cname_alvo: c.cf_cname_alvo, cf_fallback_origem: c.cf_fallback_origem, cf_fallback_status: c.cf_fallback_status,
    cf_ultimo_teste_em: c.cf_ultimo_teste_em, cf_ultimo_teste_ok: c.cf_ultimo_teste_ok, cf_ultimo_teste_erro: c.cf_ultimo_teste_erro, proxy_ips: c.proxy_ips,
    caddy_admin_url: c.caddy_admin_url, caddy_email_acme: c.caddy_email_acme, atualizado_em: c.atualizado_em, cloudflare_configurado: Boolean(c.cf_token_cifrado) } : null);

  r.get('/', exigir('escudo.ver'), (req, res) => {
    const sites = db.prepare(`SELECT e.*, c.nome AS cliente_nome FROM escudo_sites e JOIN clientes c ON c.id = e.cliente_id
      WHERE e.organizacao_id = ? AND e.status <> 'removido' ORDER BY e.status, e.hostname`).all(req.org)
      .map((s) => ({ ...s, cf_registros: s.cf_registros ? JSON.parse(s.cf_registros) : null }));
    res.json({ config: cfgPublica(pegarCfg(req.org)), sites, custos: escudo.custos(sites.filter((s) => s.modo === 'cloudflare' && s.status !== 'removido').length) });
  });

  /** Caddyfile completo da organização para colar no servidor do proxy. */
  r.get('/caddyfile', exigir('escudo.ver'), (req, res) => {
    const sites = db.prepare(`SELECT e.*, c.nome AS cliente_nome FROM escudo_sites e JOIN clientes c ON c.id = e.cliente_id WHERE e.organizacao_id = ? AND e.status <> 'removido'`).all(req.org);
    res.set('Content-Type', 'text/plain; charset=utf-8').send(escudo.caddyfile(pegarCfg(req.org), sites));
  });

  r.put('/config', exigir('escudo.configurar'), async (req, res) => {
    const b = req.body ?? {};
    const atual = pegarCfg(req.org) ?? {};
    const proxyIps = b.proxy_ips !== undefined ? String(b.proxy_ips).split(/[\s,;]+/).filter(Boolean) : null;
    if (proxyIps) for (const ip of proxyIps) if (!net.isIP(ip.split('/')[0])) throw new ErroNegocio(`IP do proxy inválido: ${ip}`, 422);
    const d = {
      cf_zone_id: b.cf_zone_id !== undefined ? v.opcional(b.cf_zone_id, 'a zona do Cloudflare', 60) : (atual.cf_zone_id ?? null),
      cf_cname_alvo: b.cf_cname_alvo !== undefined ? (b.cf_cname_alvo ? normalizarUrl(b.cf_cname_alvo).hostname : null) : (atual.cf_cname_alvo ?? null),
      cf_fallback_origem: b.cf_fallback_origem !== undefined ? (b.cf_fallback_origem ? normalizarUrl(b.cf_fallback_origem).hostname : null) : (atual.cf_fallback_origem ?? null),
      proxy_ips: proxyIps ? proxyIps.join('\n') : (atual.proxy_ips ?? null),
      caddy_admin_url: b.caddy_admin_url !== undefined ? v.opcional(b.caddy_admin_url, 'o endereço do Caddy', 200) : (atual.caddy_admin_url ?? null),
      caddy_email_acme: b.caddy_email_acme !== undefined ? (b.caddy_email_acme ? v.email(b.caddy_email_acme) : null) : (atual.caddy_email_acme ?? null),
    };
    const token = b.cf_token ? cifrar(v.texto(b.cf_token, 'o token do Cloudflare', 200)) : (atual.cf_token_cifrado ?? null);
    db.prepare(`INSERT INTO escudo_config (organizacao_id, cf_zone_id, cf_token_cifrado, cf_cname_alvo, cf_fallback_origem, proxy_ips, caddy_admin_url, caddy_email_acme, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(organizacao_id) DO UPDATE SET cf_zone_id = excluded.cf_zone_id, cf_token_cifrado = excluded.cf_token_cifrado, cf_cname_alvo = excluded.cf_cname_alvo,
        cf_fallback_origem = excluded.cf_fallback_origem, proxy_ips = excluded.proxy_ips, caddy_admin_url = excluded.caddy_admin_url, caddy_email_acme = excluded.caddy_email_acme, atualizado_em = excluded.atualizado_em`)
      .run(req.org, d.cf_zone_id, token, d.cf_cname_alvo, d.cf_fallback_origem, d.proxy_ips, d.caddy_admin_url, d.caddy_email_acme, agora());
    registrar(db, req, 'escudo_configurado', { recurso: 'escudo', depois: { ...d, cf_token: b.cf_token ? '[definido]' : undefined } });
    res.json(cfgPublica(pegarCfg(req.org)));
  });

  /** Testa o token do Cloudflare (lê a zona) e grava o status. */
  r.post('/config/testar', exigir('escudo.configurar'), async (req, res) => {
    const cfg = pegarCfg(req.org);
    if (!cfg?.cf_token_cifrado || !cfg.cf_zone_id) throw new ErroNegocio('Configure a zona e o token do Cloudflare primeiro.', 422);
    try {
      const zona = await cliente(cfg).zona();
      db.prepare('UPDATE escudo_config SET cf_ultimo_teste_em = ?, cf_ultimo_teste_ok = 1, cf_ultimo_teste_erro = NULL WHERE organizacao_id = ?').run(agora(), req.org);
      res.json({ ok: true, zona: { nome: zona.name, status: zona.status } });
    } catch (err) {
      db.prepare('UPDATE escudo_config SET cf_ultimo_teste_em = ?, cf_ultimo_teste_ok = 0, cf_ultimo_teste_erro = ? WHERE organizacao_id = ?').run(agora(), String(err.message).slice(0, 500), req.org);
      throw err;
    }
  });

  /** Põe um site atrás do escudo. Modo cloudflare: cria o custom hostname e devolve o CNAME/TXT para o cliente. */
  r.post('/sites', exigir('escudo.operar'), async (req, res) => {
    const b = req.body ?? {};
    const clienteBd = db.prepare('SELECT * FROM clientes WHERE id = ? AND organizacao_id = ? AND ativo = 1').get(Number(b.cliente_id), req.org);
    if (!clienteBd) throw new ErroNegocio('Escolha um cliente ativo.', 422);
    const { hostname } = normalizarUrl(b.hostname);
    const origem = origemEscudo(b.origem);
    const modo = v.opcao(b.modo ?? 'cloudflare', 'o modo', ['proprio', 'cloudflare']);
    if (db.prepare("SELECT 1 FROM escudo_sites WHERE hostname = ? AND status <> 'removido'").get(hostname)) throw new ErroNegocio('Este domínio já está no escudo.', 409);
    const d = {
      waf: b.waf === undefined ? 1 : (v.booleano(b.waf) ? 1 : 0),
      waf_modo: v.opcao(b.waf_modo ?? 'bloquear', 'o modo do WAF', ['bloquear', 'detectar']),
      limite_rps: v.inteiro(b.limite_rps ?? 20, 'o limite por segundo', { min: 1, max: 10000 }),
      limite_login_rpm: v.inteiro(b.limite_login_rpm ?? 10, 'o limite de login', { min: 1, max: 1000 }),
    };
    const cfg = pegarCfg(req.org);
    let cfId = null;
    let registros = null;
    let cfStatus = null;
    if (modo === 'cloudflare') {
      if (!cfg?.cf_cname_alvo) throw new ErroNegocio('Configure o CNAME de destino do Cloudflare no Escudo antes de usar o modo Cloudflare.', 422);
      const h = await cliente(cfg).criarHostname(hostname);
      cfId = h.id;
      cfStatus = h.status;
      registros = registrosDoHostname(h, cfg.cf_cname_alvo);
    }
    const id = Number(db.prepare(`INSERT INTO escudo_sites (organizacao_id, cliente_id, hostname, origem, modo, waf, waf_modo, limite_rps, limite_login_rpm, status, cf_hostname_id, cf_status, cf_registros, cf_sincronizado_em, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?, ?, ?, ?, ?, ?)`).run(req.org, clienteBd.id, hostname, origem, modo, d.waf, d.waf_modo, d.limite_rps, d.limite_login_rpm,
      cfId, cfStatus, registros ? JSON.stringify(registros) : null, modo === 'cloudflare' ? agora() : null, req.usuario.id, agora()).lastInsertRowid);
    registrar(db, req, 'escudo_site_criado', { recurso: 'escudo_site', recursoId: id, depois: { hostname, origem, modo } });
    res.status(201).json({ ...db.prepare('SELECT * FROM escudo_sites WHERE id = ?').get(id), cf_registros: registros });
  });

  const buscarSite = (req) => db.prepare('SELECT * FROM escudo_sites WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);

  /** Instruções do site: registros DNS (modo Cloudflare), regras de firewall da origem e trecho do Caddyfile. */
  r.get('/sites/:id/instrucoes', exigir('escudo.ver'), (req, res) => {
    const s = buscarSite(req);
    if (!s) throw naoEncontrado('Site');
    const cfg = pegarCfg(req.org);
    const { ips, origem } = escudo.ipsPermitidos(cfg, s);
    const origemIp = net.isIP(new URL(s.origem).hostname) ? new URL(s.origem).hostname : null;
    res.json({
      hostname: s.hostname, modo: s.modo, status: s.status,
      dns: s.cf_registros ? JSON.parse(s.cf_registros) : (s.modo === 'proprio' ? [{ tipo: 'A/CNAME', nome: s.hostname, valor: cfg?.proxy_ips?.split('\n')[0] || 'IP_DO_PROXY', para: 'Apontar o domínio para o proxy do Manager Security' }] : []),
      firewall_origem: { ips_liberados: ips, origem_ips: origem,
        ufw: escudo.firewall('ufw', { ips, origemIp, hostname: s.hostname }), iptables: escudo.firewall('iptables', { ips, origemIp, hostname: s.hostname }), mikrotik: escudo.firewall('mikrotik', { ips, origemIp, hostname: s.hostname }) },
    });
  });

  /** Atualiza do Cloudflare o status do custom hostname e do certificado. */
  r.post('/sites/:id/sincronizar', exigir('escudo.operar'), async (req, res) => {
    const s = buscarSite(req);
    if (!s) throw naoEncontrado('Site');
    if (s.modo !== 'cloudflare' || !s.cf_hostname_id) throw new ErroNegocio('Só sites no modo Cloudflare sincronizam.', 422);
    const cfg = pegarCfg(req.org);
    const h = await cliente(cfg).hostname(s.cf_hostname_id);
    const registros = registrosDoHostname(h, cfg.cf_cname_alvo);
    db.prepare('UPDATE escudo_sites SET cf_status = ?, cf_ssl_status = ?, cf_registros = ?, cf_erros = ?, cf_sincronizado_em = ? WHERE id = ?')
      .run(h.status, h.ssl?.status, JSON.stringify(registros), JSON.stringify(h.ssl?.validation_errors ?? h.verification_errors ?? []), agora(), s.id);
    res.json({ ...db.prepare('SELECT * FROM escudo_sites WHERE id = ?').get(s.id), cf_registros: registros });
  });

  r.patch('/sites/:id', exigir('escudo.operar'), (req, res) => {
    const s = buscarSite(req);
    if (!s) throw naoEncontrado('Site');
    conferirVersao(s.versao, req.body?.versao);
    const b = req.body ?? {};
    const d = {
      status: b.status !== undefined ? v.opcao(b.status, 'o status', ['pendente', 'ativo', 'pausado']) : s.status,
      waf: b.waf !== undefined ? (v.booleano(b.waf) ? 1 : 0) : s.waf,
      waf_modo: b.waf_modo !== undefined ? v.opcao(b.waf_modo, 'o modo do WAF', ['bloquear', 'detectar']) : s.waf_modo,
      limite_rps: b.limite_rps !== undefined ? v.inteiro(b.limite_rps, 'o limite por segundo', { min: 1, max: 10000 }) : s.limite_rps,
      limite_login_rpm: b.limite_login_rpm !== undefined ? v.inteiro(b.limite_login_rpm, 'o limite de login', { min: 1, max: 1000 }) : s.limite_login_rpm,
    };
    db.prepare('UPDATE escudo_sites SET status = ?, waf = ?, waf_modo = ?, limite_rps = ?, limite_login_rpm = ?, versao = versao + 1 WHERE id = ?')
      .run(d.status, d.waf, d.waf_modo, d.limite_rps, d.limite_login_rpm, s.id);
    registrar(db, req, 'escudo_site_alterado', { recurso: 'escudo_site', recursoId: s.id, antes: { status: s.status, waf: s.waf }, depois: d });
    res.json(db.prepare('SELECT * FROM escudo_sites WHERE id = ?').get(s.id));
  });

  r.delete('/sites/:id', exigir('escudo.operar'), async (req, res) => {
    const s = buscarSite(req);
    if (!s) throw naoEncontrado('Site');
    if (s.modo === 'cloudflare' && s.cf_hostname_id) { try { await cliente(pegarCfg(req.org)).removerHostname(s.cf_hostname_id); } catch { /* segue removendo localmente */ } }
    db.prepare("UPDATE escudo_sites SET status = 'removido', versao = versao + 1 WHERE id = ?").run(s.id);
    registrar(db, req, 'escudo_site_removido', { recurso: 'escudo_site', recursoId: s.id });
    res.json({ ok: true });
  });

  return r;
};

module.exports.permitido = permitido;
