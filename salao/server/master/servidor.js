'use strict';

/**
 * Servidor (só o master): situação da máquina e dos serviços, segurança (tentativas de login e bloqueio de IP),
 * backups dos bancos e reinício do sistema — tudo pelo painel, sem precisar de SSH.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns').promises;
const { execFileSync } = require('node:child_process');
const express = require('express');
const config = require('../config');
const { verificarSenha } = require('../lib/senha');
const { ErroNegocio } = require('../lib/erros');
const { lerConfigMaster, auditarMaster } = require('./db');

const INICIO = new Date().toISOString();
const DIR_BACKUPS = () => path.join(config.dados, 'backups');
const NOME_BACKUP = /^ficoumarcado-[\dT-]+Z?\.tar\.gz$/;
const MANTER_BACKUPS = 7;
const FALHAS_PARA_BLOQUEAR = 10; // em 15 minutos, do mesmo IP
const BLOQUEIO_AUTOMATICO_H = 1;

// Últimos erros do sistema (para ver no painel sem abrir o terminal).
const ERROS = [];
const consoleErro = console.error.bind(console);
console.error = (...a) => {
  ERROS.push({ em: new Date().toISOString(), texto: a.map((x) => (x instanceof Error ? x.stack || x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 2000) });
  if (ERROS.length > 100) ERROS.shift();
  consoleErro(...a);
};

/** Roda um programa com argumentos fixos (sem shell), com tempo e saída limitados; null se não existir ou falhar. */
function rodar(prog, args) {
  try { return execFileSync(prog, args, { timeout: 4000, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (err) {
    return err.stdout ? err.stdout.toString().trim() || null : null;
  }
}

const tamanho = (p) => { try { const s = fs.statSync(p); return s.isDirectory() ? fs.readdirSync(p).reduce((t, f) => t + tamanho(path.join(p, f)), 0) : s.size; } catch { return 0; } };

function sistemaOperacional() {
  try { return /PRETTY_NAME="?([^"\n]+)/.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1] ?? os.type(); } catch { return `${os.type()} ${os.release()}`; }
}

async function verificarEvolution(master) {
  const c = lerConfigMaster(master);
  if (!c.evolution_url) return { estado: 'aviso', texto: 'Não configurada' };
  try {
    const r = await fetch(c.evolution_url, { headers: { apikey: c.evolution_apikey }, signal: AbortSignal.timeout(4000) });
    return r.ok ? { estado: 'ok', texto: 'Respondendo' } : { estado: 'erro', texto: `Respondeu ${r.status}` };
  } catch { return { estado: 'erro', texto: 'Sem resposta' }; }
}

/** Domínio: para onde o DNS aponta e se o cadeado (HTTPS) já responde. */
async function verificarDominio() {
  const dominio = process.env.SALAO_DOMINIO;
  if (!dominio) return null;
  const nomes = [dominio, `www.${dominio}`, `app.${dominio}`];
  const apontamentos = await Promise.all(nomes.map(async (n) => ({ nome: n, ips: await dns.resolve4(n).catch(() => []) })));
  let https = false;
  try { https = (await fetch(`https://app.${dominio}/api/saude`, { signal: AbortSignal.timeout(5000) })).ok; } catch { /* ainda sem cadeado */ }
  return { dominio, apontamentos, https };
}

/* ---------- Backups ---------- */

function listarBackups() {
  const dir = DIR_BACKUPS();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => NOME_BACKUP.test(n)).sort().reverse()
    .map((nome) => { const s = fs.statSync(path.join(dir, nome)); return { nome, tamanho: s.size, criado_em: s.mtime.toISOString() }; });
}

/** Cópia consistente (VACUUM INTO) do banco master e de cada salão, compactada num .tar.gz; guarda os 7 últimos. */
function fazerBackup(ger) {
  const dir = DIR_BACKUPS();
  fs.mkdirSync(dir, { recursive: true });
  const marca = new Date().toISOString().replace(/[:.]/g, '-');
  const tmp = fs.mkdtempSync(path.join(dir, '.tmp-'));
  try {
    const esc = (p) => p.replace(/'/g, "''");
    ger.master.exec(`VACUUM INTO '${esc(path.join(tmp, 'master.db'))}'`);
    fs.mkdirSync(path.join(tmp, 'saloes'));
    for (const { id } of ger.master.prepare('SELECT id FROM saloes').all()) {
      ger.obter(id).db.exec(`VACUUM INTO '${esc(path.join(tmp, 'saloes', `${id}.db`))}'`);
    }
    const nome = `ficoumarcado-${marca}.tar.gz`;
    execFileSync('tar', ['-czf', path.join(dir, nome), '-C', tmp, '.'], { stdio: 'pipe' });
    for (const b of listarBackups().slice(MANTER_BACKUPS)) fs.rmSync(path.join(dir, b.nome), { force: true });
    return nome;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Backup automático: um por dia (e na subida, se o último tiver mais de 24 h). */
function agendarBackups(ger) {
  if (config.ambiente === 'test' || process.env.NODE_ENV === 'test') return;
  const talvez = () => {
    try {
      const ultimo = listarBackups()[0];
      if (!ultimo || Date.now() - new Date(ultimo.criado_em).getTime() > 23 * 3600_000) fazerBackup(ger);
    } catch (err) { console.error('[Ficou Marcado] Backup automático falhou:', err.message); }
  };
  setTimeout(talvez, 60_000).unref();
  setInterval(talvez, 3600_000).unref();
}

/* ---------- Segurança: tentativas de login e IPs bloqueados ---------- */

const LOCAL = process.env.NODE_ENV === 'test' ? /^$/ : /^(127\.|::1$|::ffff:127\.)/; // o próprio servidor (Evolution, Caddy) nunca é bloqueado

function bloqueioDe(master, ip) {
  if (LOCAL.test(ip ?? '')) return null;
  const b = master.prepare('SELECT * FROM ips_bloqueados WHERE ip = ?').get(ip);
  if (!b) return null;
  if (b.ate && b.ate < new Date().toISOString()) { master.prepare('DELETE FROM ips_bloqueados WHERE ip = ?').run(ip); return null; }
  return b;
}

/** Antes de tudo: IP bloqueado não entra. No login: registra falhas e bloqueia por 1 h quem erra demais. */
function protecao(master) {
  return (req, res, next) => {
    if (bloqueioDe(master, req.ip)) return next(new ErroNegocio('Acesso bloqueado. Fale com o suporte do Ficou Marcado.', 403));
    if (req.method === 'POST' && req.path === '/auth/login') {
      res.on('finish', () => {
        if (res.statusCode !== 401) return;
        const agora = new Date();
        master.prepare('INSERT INTO login_falhas (ip, email, criado_em) VALUES (?, ?, ?)').run(req.ip, String(req.body?.email ?? '').slice(0, 120), agora.toISOString());
        const desde = new Date(agora.getTime() - 15 * 60_000).toISOString();
        const n = master.prepare('SELECT COUNT(*) n FROM login_falhas WHERE ip = ? AND criado_em >= ?').get(req.ip, desde).n;
        if (n >= FALHAS_PARA_BLOQUEAR && !LOCAL.test(req.ip ?? '') && !bloqueioDe(master, req.ip)) {
          master.prepare('INSERT OR REPLACE INTO ips_bloqueados (ip, motivo, ate, criado_em, criado_por) VALUES (?, ?, ?, ?, NULL)')
            .run(req.ip, `${n} senhas erradas em 15 minutos`, new Date(agora.getTime() + BLOQUEIO_AUTOMATICO_H * 3600_000).toISOString(), agora.toISOString());
          auditarMaster(master, null, 'seguranca.bloqueio_automatico', { ip: req.ip, falhas: n });
        }
      });
    }
    next();
  };
}

module.exports = (ger, soMaster) => {
  const { master } = ger;
  const r = express.Router();
  agendarBackups(ger);
  // Limpeza: falhas de login com mais de 30 dias.
  master.prepare('DELETE FROM login_falhas WHERE criado_em < ?').run(new Date(Date.now() - 30 * 86400_000).toISOString());

  /** Ações sensíveis pedem a senha de novo (403 se errada, para não derrubar a sessão). */
  const confirmarSenha = (req) => {
    const senha = req.get('x-confirmacao') ?? req.body?.senha ?? '';
    const u = master.prepare('SELECT senha_hash FROM master_usuarios WHERE id = ?').get(req.master.id);
    if (!u || !verificarSenha(String(senha), u.senha_hash)) throw new ErroNegocio('Senha incorreta.', 403);
  };

  r.use('/master/servidor', soMaster);

  r.get('/master/servidor', async (_req, res) => {
    const disco = (() => { try { const s = fs.statfsSync(config.dados); return { total: s.blocks * s.bsize, livre: s.bavail * s.bsize }; } catch { return null; } })();
    const memoria = { total: os.totalmem(), livre: os.freemem() };
    const [evolution, dominio] = await Promise.all([verificarEvolution(master), verificarDominio()]);
    const caddy = rodar('systemctl', ['is-active', 'caddy']);
    const backups = listarBackups();
    const ultimoBackup = backups[0]?.criado_em ?? null;
    const usoDisco = disco ? 1 - disco.livre / disco.total : 0;
    const usoMem = 1 - memoria.livre / memoria.total;
    const servicos = [
      { nome: 'Sistema Ficou Marcado', estado: 'ok', texto: `No ar desde ${INICIO}` },
      { nome: 'Caddy (site e HTTPS)', estado: caddy === 'active' ? 'ok' : caddy ? 'erro' : 'aviso', texto: caddy === 'active' ? 'Ativo' : caddy ?? 'Não verificado' },
      { nome: 'WhatsApp (Evolution)', ...evolution },
    ];
    const verificacoes = [
      { nome: 'Espaço em disco', estado: usoDisco > 0.9 ? 'erro' : usoDisco > 0.8 ? 'aviso' : 'ok', texto: disco ? `${Math.round(usoDisco * 100)}% usado` : 'Não verificado' },
      { nome: 'Memória', estado: usoMem > 0.92 ? 'aviso' : 'ok', texto: `${Math.round(usoMem * 100)}% usada` },
      { nome: 'Backup', estado: !ultimoBackup ? 'aviso' : Date.now() - new Date(ultimoBackup).getTime() > 48 * 3600_000 ? 'erro' : 'ok', texto: ultimoBackup ? `Último em ${ultimoBackup}` : 'Nenhum ainda (o automático roda 1x por dia)' },
      ...(dominio ? [{ nome: 'Cadeado (HTTPS)', estado: dominio.https ? 'ok' : 'aviso', texto: dominio.https ? `https://app.${dominio.dominio} no ar` : 'Aguardando o DNS apontar para o servidor' }] : []),
      { nome: 'Erros recentes', estado: ERROS.length ? 'aviso' : 'ok', texto: ERROS.length ? `${ERROS.length} registrado(s) desde a subida` : 'Nenhum' },
    ];
    res.json({
      maquina: { nome: os.hostname(), sistema: sistemaOperacional(), ligado_ha_s: Math.round(os.uptime()), cpus: os.cpus().length, carga: os.loadavg().map((x) => Math.round(x * 100) / 100) },
      memoria, disco,
      processo: { node: process.version, memoria_mb: Math.round(process.memoryUsage().rss / 1048576), iniciado_em: INICIO, versao: require('./atualizar').lerVersao().versao, reinicio_automatico: Boolean(process.env.INVOCATION_ID) },
      dados: { banco_master: tamanho(config.masterDb), saloes: tamanho(config.saloesDir), backups: tamanho(DIR_BACKUPS()), qtd_saloes: master.prepare('SELECT COUNT(*) n FROM saloes').get().n },
      servicos, verificacoes, dominio,
      portas: (rodar('ss', ['-ltnH']) ?? '').split('\n').map((l) => l.trim().split(/\s+/)[3]).filter(Boolean).map((e) => e.replace(/^\[::ffff:|\]/g, '')).filter((e, i, a) => a.indexOf(e) === i).slice(0, 30),
      erros: ERROS.slice(-30).reverse(),
    });
  });

  r.get('/master/servidor/seguranca', (_req, res) => {
    const desde = new Date(Date.now() - 24 * 3600_000).toISOString();
    res.json({
      falhas_24h: master.prepare('SELECT COUNT(*) n FROM login_falhas WHERE criado_em >= ?').get(desde).n,
      por_ip: master.prepare(`SELECT ip, COUNT(*) falhas, MAX(criado_em) ultima, GROUP_CONCAT(DISTINCT email) emails FROM login_falhas
        WHERE criado_em >= ? GROUP BY ip ORDER BY falhas DESC LIMIT 50`).all(desde),
      bloqueados: master.prepare("SELECT * FROM ips_bloqueados WHERE ate IS NULL OR ate > ? ORDER BY criado_em DESC").all(new Date().toISOString()),
      regras: { falhas_para_bloquear: FALHAS_PARA_BLOQUEAR, minutos: 15, bloqueio_h: BLOQUEIO_AUTOMATICO_H },
    });
  });

  r.post('/master/servidor/ips', (req, res) => {
    const ip = String(req.body?.ip ?? '').trim();
    if (!/^[\d.:a-fA-F]{3,45}$/.test(ip)) throw new ErroNegocio('IP inválido.');
    if (ip === req.ip) throw new ErroNegocio('Este é o seu próprio IP: bloquear tiraria você do painel.');
    master.prepare('INSERT OR REPLACE INTO ips_bloqueados (ip, motivo, ate, criado_em, criado_por) VALUES (?, ?, NULL, ?, ?)')
      .run(ip, String(req.body?.motivo ?? 'Bloqueado pelo master').slice(0, 200), new Date().toISOString(), req.master.id);
    auditarMaster(master, req.master.id, 'seguranca.bloquear_ip', { ip });
    res.status(201).json({ ok: true });
  });

  r.delete('/master/servidor/ips/:ip', (req, res) => {
    master.prepare('DELETE FROM ips_bloqueados WHERE ip = ?').run(req.params.ip);
    master.prepare('DELETE FROM login_falhas WHERE ip = ?').run(req.params.ip);
    auditarMaster(master, req.master.id, 'seguranca.liberar_ip', { ip: req.params.ip });
    res.json({ ok: true });
  });

  r.get('/master/servidor/backups', (_req, res) => res.json({ backups: listarBackups(), manter: MANTER_BACKUPS }));

  r.post('/master/servidor/backups', (req, res) => {
    const nome = fazerBackup(ger);
    auditarMaster(master, req.master.id, 'servidor.backup', { nome });
    res.status(201).json({ nome });
  });

  r.get('/master/servidor/backups/:nome', (req, res) => {
    confirmarSenha(req);
    if (!NOME_BACKUP.test(req.params.nome)) throw new ErroNegocio('Backup não encontrado.', 404);
    const arquivo = path.join(DIR_BACKUPS(), req.params.nome);
    if (!fs.existsSync(arquivo)) throw new ErroNegocio('Backup não encontrado.', 404);
    auditarMaster(master, req.master.id, 'servidor.baixar_backup', { nome: req.params.nome });
    res.download(arquivo, req.params.nome);
  });

  r.post('/master/servidor/reiniciar', (req, res) => {
    confirmarSenha(req);
    if (!process.env.INVOCATION_ID) throw new ErroNegocio('O sistema não está rodando como serviço: reinicie pelo servidor.');
    auditarMaster(master, req.master.id, 'servidor.reiniciar', {});
    res.json({ ok: true });
    setTimeout(() => process.exit(0), 800);
  });

  return r;
};
module.exports.protecao = protecao;
module.exports.fazerBackup = fazerBackup;
