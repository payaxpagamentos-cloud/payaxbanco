'use strict';

process.env.NODE_ENV = 'test';
process.env.AGENCIA_SECRET = 'segredo-de-teste';
process.env.AGENCIA_LIMITE_LOGIN = '1000';
process.env.AGENCIA_API_KEY = 'chave-de-integracao-de-teste-123';
process.env.AGENCIA_PIX_CHAVE = 'financeiro@agencia.com.br';
process.env.AGENCIA_PIX_RECEBEDOR = 'Agencia Teste';
process.env.AGENCIA_PIX_CIDADE = 'Sao Paulo';
// Entregas de teste numa pasta temporária (nunca a pasta real do repositório).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.AGENCIA_ENTREGAS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'entregas-teste-'));
// "Robôs" de teste: um script que só anota que foi chamado.
const robos = fs.mkdtempSync(path.join(os.tmpdir(), 'robos-teste-'));
process.env.AGENCIA_ROBOS_CHAMADOS = path.join(robos, 'chamados.txt');
fs.writeFileSync(path.join(robos, 'expediente.sh'), `#!/bin/sh\necho "$AGENCIA_MOTIVO" >> "${process.env.AGENCIA_ROBOS_CHAMADOS}"\n`, { mode: 0o755 });
process.env.AGENCIA_EXPEDIENTE = path.join(robos, 'expediente.sh');

const { abrir } = require('../server/db');
const { criarApp } = require('../server/app');

async function iniciar() {
  const db = abrir(':memory:');
  const servidor = criarApp(db).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  const base = `http://127.0.0.1:${servidor.address().port}${require('../server/config').basePath}/api`;

  async function req(metodo, caminho, corpo, tk, cabecalhos = {}) {
    const resp = await fetch(base + caminho, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}), ...cabecalhos },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resp.text();
    let dados = texto;
    try { dados = JSON.parse(texto); } catch { /* csv / vazio */ }
    return { status: resp.status, dados, headers: resp.headers };
  }

  async function login(email = 'admin@agencia.com.br', senha = 'admin123') {
    const r = await req('POST', '/auth/login', { email, senha });
    if (r.status !== 200) throw new Error(`Login falhou para ${email}: ${JSON.stringify(r.dados)}`);
    return r.dados.token;
  }

  return {
    db, req, login, base,
    get: (c, tk) => req('GET', c, undefined, tk),
    post: (c, b, tk) => req('POST', c, b ?? {}, tk),
    patch: (c, b, tk) => req('PATCH', c, b, tk),
    put: (c, b, tk) => req('PUT', c, b, tk),
    fechar: () => new Promise((r) => servidor.close(r)),
  };
}

module.exports = { iniciar };
