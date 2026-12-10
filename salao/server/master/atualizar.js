'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { execFileSync } = require('node:child_process');
const { ErroNegocio } = require('../lib/erros');
const { auditarMaster } = require('./db');
const config = require('../config');

/**
 * Atualização pelo navegador (inclusive pelo celular): o master envia o .zip da atualização,
 * o sistema troca o próprio código e o site, guarda a versão anterior e reinicia (o systemd sobe de novo).
 * Aceita o zip do instalador (instalar-ficoumarcado.sh) ou um zip com as pastas sistema/ e site/.
 */
const RAIZ = path.join(__dirname, '..', '..');
const ITENS = ['server', 'public', 'node_modules', 'package.json', 'package-lock.json', 'versao.json'];

function lerVersao(dir = RAIZ) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'versao.json'), 'utf8')); } catch { return { versao: 'sem versão' }; }
}

function procurarPacote(dir, prof = 0) {
  if (fs.existsSync(path.join(dir, 'sistema', 'server', 'index.js'))) return dir;
  if (prof > 3) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { const r = procurarPacote(path.join(dir, e.name), prof + 1); if (r) return r; }
  }
  return null;
}
/** O zip pode trazer outros scripts (ex.: instalar-evolution.sh): vale o instalar-*.sh que tem o pacote dentro. */
function procurarInstalador(dir, prof = 0) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && /^instalar-.*\.sh$/.test(e.name) && fs.readFileSync(p, 'latin1').includes('\n__PACOTE__\n')) return p;
    if (e.isDirectory() && prof < 3) { const r = procurarInstalador(p, prof + 1); if (r) return r; }
  }
  return null;
}

/** Move pasta/arquivo; entre pontos de montagem diferentes (systemd ReadWritePaths) o rename falha com EXDEV: copia e apaga. */
function mover(de, para) {
  try { fs.renameSync(de, para); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(de, para, { recursive: true });
    fs.rmSync(de, { recursive: true, force: true });
  }
}

function aplicar(zip) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-atualizacao-'));
  try {
    const arquivo = path.join(tmp, 'pacote.zip');
    fs.writeFileSync(arquivo, zip);
    const aberto = path.join(tmp, 'aberto');
    try { execFileSync('unzip', ['-q', '-o', arquivo, '-d', aberto], { stdio: 'pipe' }); } catch (err) {
      if (err.code === 'ENOENT') throw new ErroNegocio('O servidor não tem o "unzip". Rode no servidor: apt-get install -y unzip');
      throw new ErroNegocio('Arquivo inválido: envie o .zip da atualização do Ficou Marcado.');
    }
    let base = procurarPacote(aberto);
    if (!base) {
      const inst = procurarInstalador(aberto);
      if (!inst) throw new ErroNegocio('Este .zip não é uma atualização do Ficou Marcado.');
      const texto = fs.readFileSync(inst, 'latin1');
      const i = texto.indexOf('\n__PACOTE__\n');
      if (i < 0) throw new ErroNegocio('Instalador sem o pacote dentro.');
      const tgz = path.join(tmp, 'pacote.tgz');
      fs.writeFileSync(tgz, Buffer.from(texto.slice(i + 12).replace(/\s+/g, ''), 'base64'));
      const ext = path.join(tmp, 'ext');
      fs.mkdirSync(ext);
      execFileSync('tar', ['-xzf', tgz, '-C', ext], { stdio: 'pipe' });
      base = procurarPacote(ext);
      if (!base) throw new ErroNegocio('Pacote incompleto.');
    }
    const novo = path.join(base, 'sistema');
    try { execFileSync(process.execPath, ['--check', path.join(novo, 'server', 'index.js')], { stdio: 'pipe' }); } catch {
      throw new ErroNegocio('A atualização tem um erro e não foi aplicada.');
    }
    const anterior = lerVersao();
    // Guarda a versão atual (as 3 últimas) e coloca a nova no lugar.
    const versoes = path.join(RAIZ, '.versoes'); // mesma pasta do sistema: troca rápida e sem depender de onde fica o data/
    const guarda = path.join(versoes, new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(guarda, { recursive: true });
    try {
      for (const item of ITENS) {
        const atual = path.join(RAIZ, item);
        if (fs.existsSync(path.join(novo, item)) && fs.existsSync(atual)) mover(atual, path.join(guarda, item));
      }
      for (const item of ITENS) {
        const origem = path.join(novo, item);
        if (fs.existsSync(origem)) fs.cpSync(origem, path.join(RAIZ, item), { recursive: true });
      }
    } catch (err) {
      // Volta a versão que estava rodando.
      for (const item of ITENS) {
        if (!fs.existsSync(path.join(guarda, item))) continue;
        fs.rmSync(path.join(RAIZ, item), { recursive: true, force: true });
        mover(path.join(guarda, item), path.join(RAIZ, item));
      }
      fs.rmSync(guarda, { recursive: true, force: true });
      throw err;
    }
    const antigas = fs.readdirSync(versoes).sort();
    for (const v of antigas.slice(0, Math.max(0, antigas.length - 3))) fs.rmSync(path.join(versoes, v), { recursive: true, force: true });
    // Site
    let site = false;
    const dirSite = process.env.SALAO_SITE_DIR;
    if (dirSite && fs.existsSync(path.join(base, 'site', 'index.html'))) {
      try {
        for (const e of fs.readdirSync(dirSite)) fs.rmSync(path.join(dirSite, e), { recursive: true, force: true });
        fs.cpSync(path.join(base, 'site'), dirSite, { recursive: true });
        const dominio = process.env.SALAO_DOMINIO;
        if (dominio && dominio !== 'ficoumarcado.com.br') {
          const idx = path.join(dirSite, 'index.html');
          fs.writeFileSync(idx, fs.readFileSync(idx, 'utf8').replaceAll('app.ficoumarcado.com.br', `app.${dominio}`));
        }
        site = true;
      } catch (err) { console.error('[Ficou Marcado] Atualização do site:', err.message); }
    }
    return { anterior: anterior.versao, nova: lerVersao().versao, site };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = (master, soMaster) => {
  const r = express.Router();
  r.get('/master/versao', (_req, res) => res.json({ ...lerVersao(), reinicio_automatico: Boolean(process.env.INVOCATION_ID), site: Boolean(process.env.SALAO_SITE_DIR) }));
  r.post('/master/atualizar', soMaster, express.raw({ type: () => true, limit: '120mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw new ErroNegocio('Escolha o arquivo .zip da atualização.');
    let r2;
    try { r2 = aplicar(req.body); } catch (err) {
      if (err instanceof ErroNegocio) throw err;
      console.error('[Ficou Marcado] Atualização:', err);
      throw new ErroNegocio(`Não foi possível atualizar (${err.code ?? err.message}). Nada foi alterado ou a versão anterior foi mantida em .versoes.`, 500);
    }
    auditarMaster(master, req.master.id, 'sistema.atualizar', r2);
    const reinicia = Boolean(process.env.INVOCATION_ID); // rodando pelo systemd: sai e o serviço sobe com o código novo
    res.json({ ok: true, ...r2, reiniciando: reinicia });
    if (reinicia) setTimeout(() => process.exit(0), 800);
  });
  return r;
};
module.exports.lerVersao = lerVersao;
